import {
  BEDROCK_PRICES_AP_SOUTHEAST_2,
  BedrockPriceTableSchema,
} from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import { estimateTodayCost } from "./fallback";
import type { HourlyTokens } from "./fallback";

// System Architecture - Today's cost fallback and Price table
// (effective-dated): tokens by type and by UTC hour x the price in effect at
// that hour, summed; a gap is priceMissing, never 0 (Rule 20.12 spirit).
// The prices below are test data, not production prices.
const SONNET = "anthropic.claude-sonnet-4-20250514-v1:0";
const SONNET_B = "anthropic.claude-sonnet-4-5-20250929-v1:0";
const TITAN = "amazon.titan-embed-text-v2:0";

const price = (overrides: Record<string, unknown>) => ({
  modelId: SONNET,
  effectiveFrom: "2026-01-01T00:00:00Z",
  input: 3,
  output: 15,
  section: "geo-and-in-region",
  region: "ap-southeast-2",
  source: "https://aws.amazon.com/bedrock/pricing/",
  recordedAt: "2026-11-14",
  ...overrides,
});

const prices = BedrockPriceTableSchema.parse([
  price({ cacheWrite: 3.75, cacheRead: 0.3 }),
  price({
    effectiveFrom: "2026-12-01T12:00:00Z",
    input: 2,
    output: 10,
    cacheWrite: 2.5,
    cacheRead: 0.2,
  }),
  price({ modelId: SONNET_B, input: 4, output: 20 }),
  price({ modelId: TITAN, input: 0.1, output: undefined }),
]);

const row = (
  hour: string,
  overrides: Partial<HourlyTokens> = {},
): HourlyTokens => ({
  accountId: "123456789012",
  modelKey: "claude-sonnet",
  modelId: SONNET,
  hour,
  inputTokens: 0,
  outputTokens: 0,
  ...overrides,
});

describe("estimateTodayCost (Today's cost fallback; Price table - Lookup; T-CL7)", () => {
  it("prices tokens per 1M by type: input and output", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T00:00:00Z", {
          inputTokens: 1_000_000,
          outputTokens: 500_000,
        }),
      ],
      prices,
    );
    expect(result).toEqual({
      priced: true,
      cost: 3 + 7.5,
      priceEffectiveFrom: ["2026-01-01T00:00:00Z"],
    });
  });

  it("prices cache write and cache read when the entry has them", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T00:00:00Z", {
          cacheWriteTokens: 1_000_000,
          cacheReadTokens: 2_000_000,
        }),
      ],
      prices,
    );
    expect(result.priced && result.cost).toBeCloseTo(3.75 + 0.6, 9);
  });

  it("sums the hours of the day, each at its own price", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T10:00:00Z", { inputTokens: 1_000_000 }),
        row("2026-12-01T11:00:00Z", { inputTokens: 1_000_000 }),
      ],
      prices,
    );
    expect(result.priced && result.cost).toBeCloseTo(6, 9);
  });

  it("splits the day at the hour a price change took effect and records both effectiveFrom values", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T11:00:00Z", { inputTokens: 1_000_000 }),
        row("2026-12-01T12:00:00Z", { inputTokens: 1_000_000 }),
      ],
      prices,
    );
    expect(result).toEqual({
      priced: true,
      cost: 3 + 2,
      priceEffectiveFrom: ["2026-01-01T00:00:00Z", "2026-12-01T12:00:00Z"],
    });
  });

  it("prices each row by its own base model id inside one canonical model", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T01:00:00Z", { inputTokens: 1_000_000 }),
        row("2026-12-01T01:00:00Z", {
          modelId: SONNET_B,
          inputTokens: 1_000_000,
        }),
      ],
      prices,
    );
    expect(result.priced && result.cost).toBeCloseTo(3 + 4, 9);
  });

  it("is priceMissing, with no cost, when no model entry is in effect at an hour", () => {
    const result = estimateTodayCost(
      [row("2025-12-31T23:00:00Z", { inputTokens: 1_000 })],
      prices,
    );
    expect(result).toEqual({ priced: false, priceMissing: true });
  });

  it("is priceMissing for an unknown model and for an empty price table", () => {
    const rows = [
      row("2026-12-01T01:00:00Z", {
        modelId: "meta.llama3-70b",
        inputTokens: 5,
      }),
    ];
    expect(estimateTodayCost(rows, prices)).toEqual({
      priced: false,
      priceMissing: true,
    });
    expect(
      estimateTodayCost([row("2026-12-01T01:00:00Z", { inputTokens: 5 })], []),
    ).toEqual({ priced: false, priceMissing: true });
  });

  it("is priceMissing when tokens of a type have no price (cache tokens on an entry without cache prices)", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T01:00:00Z", {
          modelId: SONNET_B,
          inputTokens: 1_000,
          cacheReadTokens: 1,
        }),
      ],
      prices,
    );
    expect(result).toEqual({ priced: false, priceMissing: true });
  });

  it("is priceMissing for output tokens on an input-only entry, but not when output is zero", () => {
    const base = { modelId: TITAN, inputTokens: 1_000_000 };
    expect(
      estimateTodayCost(
        [row("2026-12-01T01:00:00Z", { ...base, outputTokens: 10 })],
        prices,
      ),
    ).toEqual({ priced: false, priceMissing: true });
    const ok = estimateTodayCost(
      [row("2026-12-01T01:00:00Z", { ...base, outputTokens: 0 })],
      prices,
    );
    expect(ok.priced && ok.cost).toBeCloseTo(0.1, 9);
  });

  it("gives the whole model no estimate when only one hour lacks a price", () => {
    const result = estimateTodayCost(
      [
        row("2026-12-01T01:00:00Z", { inputTokens: 1_000_000 }),
        row("2025-01-01T01:00:00Z", { inputTokens: 1_000_000 }),
      ],
      prices,
    );
    expect(result.priced).toBe(false);
    expect(result).not.toHaveProperty("cost");
  });
});

// System Architecture - Price table, unit PR1: T-PR4 and PR1-D1. Uses the
// committed production entries; the expected costs are hand-computed from
// the user-confirmed numbers (USD per 1M tokens).
describe("estimateTodayCost with the committed entries (Price table - PR1-D1; T-PR4)", () => {
  const HOUR = "2026-12-09T03:00:00Z";
  const ids = [
    "anthropic.claude-opus-5-5",
    "anthropic.claude-sonnet-5-5",
    "anthropic.claude-haiku-5-5",
  ];

  it.each(ids)(
    "%s is priced, not priceMissing, after its effectiveFrom",
    (modelId) => {
      const result = estimateTodayCost(
        [row(HOUR, { modelId, inputTokens: 1_000, outputTokens: 1_000 })],
        BEDROCK_PRICES_AP_SOUTHEAST_2,
      );
      expect(result.priced).toBe(true);
    },
  );

  it("prices Sonnet 5.5 exactly: 1M in, 1M out, 1M cache write, 1M cache read", () => {
    const result = estimateTodayCost(
      [
        row(HOUR, {
          modelId: "anthropic.claude-sonnet-5-5",
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
          cacheWriteTokens: 1_000_000,
          cacheReadTokens: 1_000_000,
        }),
      ],
      BEDROCK_PRICES_AP_SOUTHEAST_2,
    );
    expect(result.priced && result.cost).toBeCloseTo(2.2 + 11 + 2.75 + 0.11, 9);
    expect(result.priced && result.priceEffectiveFrom).toEqual([
      "2026-11-01T00:00:00Z",
    ]);
  });

  it("is priceMissing for a model with no entry (Titan embeddings)", () => {
    const result = estimateTodayCost(
      [row(HOUR, { modelId: TITAN, inputTokens: 1_000 })],
      BEDROCK_PRICES_AP_SOUTHEAST_2,
    );
    expect(result).toEqual({ priced: false, priceMissing: true });
  });

  it("is priceMissing for an hour before the entries took effect (PR1-D3)", () => {
    const result = estimateTodayCost(
      [
        row("2026-10-31T23:00:00Z", {
          modelId: "anthropic.claude-sonnet-5-5",
          inputTokens: 1_000,
        }),
      ],
      BEDROCK_PRICES_AP_SOUTHEAST_2,
    );
    expect(result).toEqual({ priced: false, priceMissing: true });
  });
});

// System Architecture - Price table, PR1b-D1; T-PR6: the captured models
// (Claude 4.x and Nova Micro) are priced from the committed entries. Expected
// costs are hand-computed (USD per 1M tokens) from the entries' numbers.
describe("estimateTodayCost on the PR1b models (Price table - PR1b-D1; T-PR6)", () => {
  const HOUR = "2026-12-15T03:00:00Z";
  const claude = [
    ["anthropic.claude-haiku-4-5-20251001-v1:0", 1.1, 5.5, 1.375, 0.11],
    ["anthropic.claude-opus-4-6-v1", 5.5, 27.5, 6.875, 0.55],
    ["anthropic.claude-sonnet-4-5-20250929-v1:0", 3.3, 16.5, 4.125, 0.33],
    ["anthropic.claude-sonnet-4-6", 3.3, 16.5, 4.125, 0.33],
  ] as const;

  it.each(claude)(
    "%s is priced with all four token types",
    (modelId, input, output, cacheWrite, cacheRead) => {
      const result = estimateTodayCost(
        [
          row(HOUR, {
            modelId,
            inputTokens: 1_000_000,
            outputTokens: 2_000_000,
            cacheWriteTokens: 1_000_000,
            cacheReadTokens: 10_000_000,
          }),
        ],
        BEDROCK_PRICES_AP_SOUTHEAST_2,
      );
      expect(result.priced).toBe(true);
      expect(result.priced && result.cost).toBeCloseTo(
        input + 2 * output + cacheWrite + 10 * cacheRead,
        9,
      );
    },
  );

  it("amazon.nova-micro-v1:0 is priced for input, output and cache read", () => {
    const result = estimateTodayCost(
      [
        row(HOUR, {
          modelId: "amazon.nova-micro-v1:0",
          inputTokens: 2_000_000,
          outputTokens: 1_000_000,
          cacheReadTokens: 4_000_000,
        }),
      ],
      BEDROCK_PRICES_AP_SOUTHEAST_2,
    );
    expect(result.priced).toBe(true);
    expect(result.priced && result.cost).toBeCloseTo(
      2 * 0.037 + 0.148 + 4 * 0.00925,
      9,
    );
  });

  it("Nova Micro cache-write tokens are priceMissing, never 0 (PR1b-D2)", () => {
    const result = estimateTodayCost(
      [
        row(HOUR, {
          modelId: "amazon.nova-micro-v1:0",
          inputTokens: 1_000,
          cacheWriteTokens: 1_000,
        }),
      ],
      BEDROCK_PRICES_AP_SOUTHEAST_2,
    );
    expect(result).toEqual({ priced: false, priceMissing: true });
  });
});
