import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BEDROCK_PRICES_AP_SOUTHEAST_2,
  BedrockPriceEntrySchema,
} from "@llm-usage-lens/shared";
import { afterAll, describe, expect, it } from "vitest";

import { generateBedrockPrices } from "./generate-bedrock-prices";

// System Architecture - Price table (effective-dated), unit PR1:
// "Entries and their source", PR1-D3, PR1-D4; tests T-PR1 and T-PR2.
// The fixture is a trimmed copy of the real AWS Price List file
// (AmazonBedrockFoundationModels, ap-southeast-2, 20261208131252) plus rows
// marked SYN* that are synthetic: a long_ctx, a Priority and a Flex row for
// Sonnet 5.5 and a "Synthetic Per1K Model" priced per 1K tokens.
const FIXTURE_PATH = join(
  __dirname,
  "fixtures",
  "bedrock-offer-ap-southeast-2.fixture.json",
);
const SCRIPT_PATH = join(__dirname, "generate-bedrock-prices.ts");
const offer: unknown = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));

const META = {
  source: "https://example.test/offer.json",
  recordedAt: "2026-12-09",
};
const svc = (name: string) => `${name} (Amazon Bedrock Edition)`;
const SONNET55 = {
  servicename: svc("Claude Sonnet 5.5"),
  modelId: "anthropic.claude-sonnet-5-5",
};
const SONNET45 = {
  servicename: svc("Claude Sonnet 4.5"),
  modelId: "anthropic.claude-sonnet-4-5-20250929-v1:0",
};
const HAIKU3 = {
  servicename: svc("Claude 3 Haiku"),
  modelId: "anthropic.claude-3-haiku-20240307-v1:0",
};
const FABLE = {
  servicename: svc("Claude Fable 5.1"),
  modelId: "anthropic.claude-fable-5-1",
};
const PER_1K = {
  servicename: svc("Synthetic Per1K Model"),
  modelId: "synthetic.per-1k",
};

describe("generateBedrockPrices (Price table - PR1-D4; T-PR1)", () => {
  it("emits the Standard Geo/In-region rates of the new usage-type style, ignoring global, 1h, long_ctx, Priority and Flex rows", () => {
    const { entries, missing } = generateBedrockPrices(offer, [SONNET55], META);
    expect(entries).toEqual([
      {
        modelId: SONNET55.modelId,
        effectiveFrom: "2026-11-01T00:00:00Z",
        input: 2.2,
        output: 11,
        cacheWrite: 2.75,
        cacheRead: 0.11,
        section: "geo-and-in-region",
        region: "ap-southeast-2",
        source: META.source,
        recordedAt: META.recordedAt,
      },
    ]);
    expect(missing).toEqual([]);
  });

  it("reads the older usage-type style and takes the 5-minute cache write, not CacheWrite1h (PR1-D2)", () => {
    const { entries } = generateBedrockPrices(offer, [SONNET45], META);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      modelId: SONNET45.modelId,
      input: 3.3,
      output: 16.5,
      cacheWrite: 4.125,
      cacheRead: 0.33,
    });
  });

  it("emits an entry without the cache fields and lists them missing when the file has no cache rate (nothing invented)", () => {
    const { entries, missing } = generateBedrockPrices(offer, [HAIKU3], META);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ input: 0.25, output: 1.25 });
    expect(entries[0]).not.toHaveProperty("cacheWrite");
    expect(entries[0]).not.toHaveProperty("cacheRead");
    expect(missing).toEqual([
      {
        modelId: HAIKU3.modelId,
        servicename: HAIKU3.servicename,
        rates: ["cacheWrite", "cacheRead"],
      },
    ]);
  });

  it("emits no entry for a model with only Global rows and reports every rate missing", () => {
    const { entries, missing } = generateBedrockPrices(offer, [FABLE], META);
    expect(entries).toEqual([]);
    expect(missing).toEqual([
      {
        modelId: FABLE.modelId,
        servicename: FABLE.servicename,
        rates: ["input", "output", "cacheWrite", "cacheRead"],
      },
    ]);
  });

  it("emits no entry and reports all rates missing for a servicename the file does not contain", () => {
    const ghost = { servicename: svc("Not In File"), modelId: "x.ghost" };
    const { entries, missing } = generateBedrockPrices(offer, [ghost], META);
    expect(entries).toEqual([]);
    expect(missing.map((m) => m.modelId)).toEqual(["x.ghost"]);
  });

  it("scales a per-1K-tokens unit by 1000 without float noise (PR1-D4; synthetic rows)", () => {
    const { entries } = generateBedrockPrices(offer, [PER_1K], META);
    expect(entries[0]?.input).toBe(0.3);
    expect(entries[0]?.output).toBe(0.6);
  });

  it("handles several models in one call, keeping the list order, and every entry passes BedrockPriceEntrySchema", () => {
    const { entries } = generateBedrockPrices(
      offer,
      [HAIKU3, FABLE, SONNET55, SONNET45, PER_1K],
      META,
    );
    expect(entries.map((e) => e.modelId)).toEqual([
      HAIKU3.modelId,
      SONNET55.modelId,
      SONNET45.modelId,
      PER_1K.modelId,
    ]);
    for (const entry of entries) {
      expect(BedrockPriceEntrySchema.safeParse(entry).success).toBe(true);
    }
  });

  it("rejects input that is not an AWS Price List offer rather than returning an empty result", () => {
    expect(() => generateBedrockPrices({}, [SONNET55], META)).toThrow();
    expect(() => generateBedrockPrices(null, [SONNET55], META)).toThrow();
  });
});

describe("generate-bedrock-prices CLI and source (PR1-D4; T-PR2)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr1-gen-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const runCli = (args: string[]) =>
    execFileSync("pnpm", ["exec", "tsx", SCRIPT_PATH, ...args], {
      encoding: "utf8",
      env: { ...process.env, HTTPS_PROXY: "", HTTP_PROXY: "" },
      timeout: 60_000,
    });

  it("writes only to the --out path and prints nothing else to the directory", () => {
    const out = join(dir, "entries.out");
    runCli([FIXTURE_PATH, "--out", out]);
    expect(readdirSync(dir)).toEqual(["entries.out"]);
    const written = readFileSync(out, "utf8");
    expect(written).toContain("anthropic.claude-sonnet-5-5");
    expect(written).toContain("2026-11-01T00:00:00Z");
  });

  it("prints entries to stdout when no --out is given and creates no file", () => {
    const before = readdirSync(dir).length;
    const stdout = runCli([FIXTURE_PATH]);
    expect(stdout).toContain("anthropic.claude-sonnet-5-5");
    expect(readdirSync(dir)).toHaveLength(before);
  });

  // PR1b-D2 (last sentence), T-PR5: --offer amazon reads the AmazonBedrock offer
  // and, without --source, records that offer's URL as the source.
  const NOVA_FIXTURE_PATH = join(
    __dirname,
    "fixtures",
    "bedrock-amazon-offer-ap-southeast-2.fixture.json",
  );
  const AMAZON_OFFER_URL =
    "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/ap-southeast-2/index.json";

  it("--offer amazon without --source records the AmazonBedrock offer URL as source (PR1b-D2; T-PR5)", () => {
    const out = join(dir, "amazon-default-source.out");
    runCli([NOVA_FIXTURE_PATH, "--offer", "amazon", "--out", out]);
    const written = readFileSync(out, "utf8");
    expect(written).toContain("amazon.nova-micro-v1:0");
    expect(written).toContain(AMAZON_OFFER_URL);
    expect(written).not.toContain("AmazonBedrockFoundationModels");
  });

  it("--offer amazon with --source records the given source (PR1b-D2; T-PR5)", () => {
    const out = join(dir, "amazon-explicit-source.out");
    runCli([
      NOVA_FIXTURE_PATH,
      "--offer",
      "amazon",
      "--source",
      "https://example.test/custom.json",
      "--out",
      out,
    ]);
    const written = readFileSync(out, "utf8");
    expect(written).toContain("https://example.test/custom.json");
    expect(written).not.toContain(AMAZON_OFFER_URL);
  });

  it("an unknown --offer value fails and writes nothing (PR1b-D2; T-PR5)", () => {
    const out = join(dir, "unknown-offer.out");
    expect(() =>
      execFileSync(
        "pnpm",
        [
          "exec",
          "tsx",
          SCRIPT_PATH,
          NOVA_FIXTURE_PATH,
          "--offer",
          "bogus",
          "--out",
          out,
        ],
        {
          encoding: "utf8",
          stdio: "pipe",
          env: { ...process.env, HTTPS_PROXY: "", HTTP_PROXY: "" },
          timeout: 60_000,
        },
      ),
    ).toThrow();
    expect(readdirSync(dir)).not.toContain("unknown-offer.out");
  });

  it("imports no network module, so it cannot make a call (no fetch, http, https, net, undici)", () => {
    const source = readFileSync(SCRIPT_PATH, "utf8");
    expect(source).not.toMatch(
      /(?:from|require\()\s*["'](?:node:)?(?:https?|net|tls|http2|dns|undici)["']/,
    );
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/XMLHttpRequest|WebSocket/);
  });
});

// System Architecture - Price table, PR1-D3, PR1-D4; T-PR3: the committed
// Sonnet 5.5 entry is what the generator emits from the fixture's rows.
describe("committed price table regeneration (T-PR3)", () => {
  it("the generator on the fixture's Sonnet 5.5 rows equals the committed Sonnet 5.5 entry", () => {
    const { entries } = generateBedrockPrices(offer, [SONNET55], {
      source:
        "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261208131252/ap-southeast-2/index.json",
      recordedAt: "2026-12-09",
    });
    expect(entries).toEqual(
      BEDROCK_PRICES_AP_SOUTHEAST_2.filter(
        (entry) => entry.modelId === SONNET55.modelId,
      ),
    );
  });
});

// System Architecture - Price table, PR1b-D2; T-PR5: the AmazonBedrock offer
// names the model in the usage type (APS2-NovaMicro-input-tokens). The fixture
// is cut from the real file (version 20261211204013): the five APS2-NovaMicro-*
// products with their OnDemand terms, batch rows included.
describe("generateBedrockPrices on the AmazonBedrock offer (PR1b-D2; T-PR5)", () => {
  const novaOffer: unknown = JSON.parse(
    readFileSync(
      join(
        __dirname,
        "fixtures",
        "bedrock-amazon-offer-ap-southeast-2.fixture.json",
      ),
      "utf8",
    ),
  );
  const NOVA_MICRO = {
    servicename: "Amazon Bedrock",
    usageTypeModel: "NovaMicro",
    modelId: "amazon.nova-micro-v1:0",
  };

  it("reads input, output and cache-read per 1M, ignores batch rows and invents no cache write", () => {
    const { entries, missing } = generateBedrockPrices(
      novaOffer,
      [NOVA_MICRO],
      META,
    );
    expect(entries).toEqual([
      {
        modelId: NOVA_MICRO.modelId,
        effectiveFrom: "2026-12-01T00:00:00Z",
        input: 0.037,
        output: 0.148,
        cacheRead: 0.00925,
        section: "geo-and-in-region",
        region: "ap-southeast-2",
        source: META.source,
        recordedAt: META.recordedAt,
      },
    ]);
    expect(entries[0]).not.toHaveProperty("cacheWrite");
    expect(BedrockPriceEntrySchema.safeParse(entries[0]).success).toBe(true);
    expect(missing).toEqual([
      {
        modelId: NOVA_MICRO.modelId,
        servicename: NOVA_MICRO.servicename,
        rates: ["cacheWrite"],
      },
    ]);
  });
});
