import { BedrockPriceTableSchema } from "@llm-usage-lens/shared";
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
