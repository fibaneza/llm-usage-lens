import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  BedrockPriceEntrySchema,
  type BedrockPriceEntry,
} from "@llm-usage-lens/shared";
import { z } from "zod";

// System Architecture — Price table, unit PR1 (PR1-D4): reads an AWS Price
// List offer file given by path, makes no network call, and writes only where
// told. The user confirms every number before entries are committed.
const OfferSchema = z.looseObject({
  products: z.record(
    z.string(),
    z.looseObject({
      attributes: z.looseObject({
        usagetype: z.string().optional(),
        servicename: z.string().optional(),
      }),
    }),
  ),
  terms: z.looseObject({
    OnDemand: z.record(
      z.string(),
      z.record(
        z.string(),
        z.looseObject({
          effectiveDate: z.string(),
          priceDimensions: z.record(
            z.string(),
            z.looseObject({
              unit: z.string(),
              pricePerUnit: z.looseObject({ USD: z.string().optional() }),
            }),
          ),
        }),
      ),
    ),
  }),
});

type RateName = "input" | "output" | "cacheWrite" | "cacheRead";
const RATE_NAMES: readonly RateName[] = [
  "input",
  "output",
  "cacheWrite",
  "cacheRead",
];

// Standard Geo / In-region, 5-minute cache write (PR1-D2). Anything else
// (global, batch, long_ctx, 1h, priority, flex, provisioned) matches nothing.
const USAGE_TYPE_RATE: Readonly<Record<string, RateName>> = {
  "input_tokens_standard-Units": "input",
  "InputTokenCount-Units": "input",
  "output_tokens_standard-Units": "output",
  "OutputTokenCount-Units": "output",
  "cache_write_tokens_standard-Units": "cacheWrite",
  "CacheWriteInputTokenCount-Units": "cacheWrite",
  "cache_read_tokens_standard-Units": "cacheRead",
  "CacheReadInputTokenCount-Units": "cacheRead",
};
const USAGE_PREFIX = /^[A-Z0-9]+-MP:[A-Z0-9]+_/;

const UNIT_SCALE: Readonly<Record<string, number>> = {
  "1M tokens": 1,
  "1K tokens": 1000,
};

export type PriceModel = { servicename: string; modelId: string };
export type PriceMeta = { source: string; recordedAt: string };
export type MissingRates = {
  modelId: string;
  servicename: string;
  rates: RateName[];
};

export const DEFAULT_PRICE_MODELS: readonly PriceModel[] = [
  {
    servicename: "Claude Opus 5.5 (Amazon Bedrock Edition)",
    modelId: "anthropic.claude-opus-5-5",
  },
  {
    servicename: "Claude Sonnet 5.5 (Amazon Bedrock Edition)",
    modelId: "anthropic.claude-sonnet-5-5",
  },
  {
    servicename: "Claude Haiku 5.5 (Amazon Bedrock Edition)",
    modelId: "anthropic.claude-haiku-5-5",
  },
];

const round10 = (value: number): number => Math.round(value * 1e10) / 1e10;

export function generateBedrockPrices(
  offer: unknown,
  models: readonly PriceModel[],
  meta: PriceMeta,
): { entries: BedrockPriceEntry[]; missing: MissingRates[] } {
  const parsed = OfferSchema.parse(offer);
  const onDemand = parsed.terms.OnDemand;

  const entries: BedrockPriceEntry[] = [];
  const missing: MissingRates[] = [];

  for (const model of models) {
    const rates: Partial<Record<RateName, number>> = {};
    let effectiveFrom: string | undefined;

    for (const [sku, product] of Object.entries(parsed.products)) {
      const { servicename, usagetype } = product.attributes;
      if (servicename !== model.servicename || usagetype === undefined) {
        continue;
      }
      const rate = USAGE_TYPE_RATE[usagetype.replace(USAGE_PREFIX, "")];
      if (rate === undefined || rates[rate] !== undefined) continue;

      const term = Object.values(onDemand[sku] ?? {})[0];
      const dimension = term && Object.values(term.priceDimensions)[0];
      if (!term || !dimension) continue;
      const scale = UNIT_SCALE[dimension.unit];
      const usd = Number(dimension.pricePerUnit.USD);
      if (scale === undefined || !Number.isFinite(usd)) continue;

      rates[rate] = round10(usd * scale);
      effectiveFrom ??= term.effectiveDate;
    }

    const absent = RATE_NAMES.filter((name) => rates[name] === undefined);
    if (absent.length > 0) {
      missing.push({
        modelId: model.modelId,
        servicename: model.servicename,
        rates: absent,
      });
    }
    if (rates.input === undefined || effectiveFrom === undefined) continue;

    entries.push(
      BedrockPriceEntrySchema.parse({
        modelId: model.modelId,
        effectiveFrom,
        input: rates.input,
        ...(rates.output !== undefined && { output: rates.output }),
        ...(rates.cacheWrite !== undefined && {
          cacheWrite: rates.cacheWrite,
        }),
        ...(rates.cacheRead !== undefined && { cacheRead: rates.cacheRead }),
        section: "geo-and-in-region",
        region: "ap-southeast-2",
        source: meta.source,
        recordedAt: meta.recordedAt,
      }),
    );
  }

  return { entries, missing };
}

const DEFAULT_SOURCE =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/ap-southeast-2/index.json";

function optionValue(
  args: readonly string[],
  name: string,
): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export function runGenerateBedrockPrices(args: readonly string[]): void {
  const optionNames = ["--out", "--source", "--recorded-at"];
  const file = args.find(
    (arg, i) =>
      !arg.startsWith("--") && !optionNames.includes(args[i - 1] ?? ""),
  );
  if (file === undefined) {
    throw new Error(
      "usage: generate-bedrock-prices <offer-file> [--out <file>] [--source <url>] [--recorded-at YYYY-MM-DD]",
    );
  }
  const offer: unknown = JSON.parse(readFileSync(file, "utf8"));
  const { entries, missing } = generateBedrockPrices(
    offer,
    DEFAULT_PRICE_MODELS,
    {
      source: optionValue(args, "--source") ?? DEFAULT_SOURCE,
      recordedAt:
        optionValue(args, "--recorded-at") ??
        new Date().toISOString().slice(0, 10),
    },
  );
  const text = `${JSON.stringify(entries, null, 2)}\n`;
  const out = optionValue(args, "--out");
  if (out === undefined) process.stdout.write(text);
  else writeFileSync(out, text);
  for (const item of missing) {
    process.stderr.write(
      `missing ${item.rates.join(", ")} for ${item.modelId} (${item.servicename})\n`,
    );
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  try {
    runGenerateBedrockPrices(process.argv.slice(2));
  } catch (error: unknown) {
    process.stderr.write(
      `generate-bedrock-prices failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
