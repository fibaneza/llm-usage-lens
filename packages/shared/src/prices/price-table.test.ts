import { describe, expect, it } from "vitest";

import {
  BedrockPriceEntrySchema,
  BedrockPriceTableSchema,
  lookupBedrockPrice,
} from "./price-table";

// T-CL7. System Architecture - Price table (effective-dated): the entry
// schema, the append-only table validation and the hourly lookup. Entries in
// this file are test data, not production prices.
const SONNET = "anthropic.claude-sonnet-4-20250514-v1:0";
const TITAN = "amazon.titan-embed-text-v2:0";

const entry = (overrides: Record<string, unknown> = {}) => ({
  modelId: SONNET,
  effectiveFrom: "2026-01-01T00:00:00Z",
  input: 3,
  output: 15,
  cacheWrite: 3.75,
  cacheRead: 0.3,
  section: "geo-and-in-region",
  region: "ap-southeast-2",
  source: "https://aws.amazon.com/bedrock/pricing/",
  recordedAt: "2026-11-14",
  ...overrides,
});

describe("BedrockPriceEntrySchema (Price table - Location and shape)", () => {
  it("accepts a full entry and an input-only entry with a note", () => {
    expect(BedrockPriceEntrySchema.safeParse(entry()).success).toBe(true);
    const titan = entry({ modelId: TITAN, note: "embedding" });
    for (const key of ["output", "cacheWrite", "cacheRead"]) {
      delete (titan as Record<string, unknown>)[key];
    }
    expect(BedrockPriceEntrySchema.safeParse(titan).success).toBe(true);
  });

  it.each([
    [
      "a negative input price (System Architecture - Price table, T-CL7)",
      { input: -0.01 },
    ],
    [
      "a negative output price (System Architecture - Price table, T-CL7)",
      { output: -0.01 },
    ],
    [
      "a negative cacheWrite price (System Architecture - Price table, T-CL7)",
      { cacheWrite: -0.01 },
    ],
    [
      "a negative cacheRead price (System Architecture - Price table, T-CL7)",
      { cacheRead: -0.01 },
    ],
    [
      "effectiveFrom with a UTC offset",
      { effectiveFrom: "2026-01-01T00:00:00+10:00" },
    ],
    ["effectiveFrom as a bare date", { effectiveFrom: "2026-01-01" }],
    ["another region", { region: "us-east-1" }],
    ["another section", { section: "global" }],
    ["no source", { source: undefined }],
    ["no input price", { input: undefined }],
    ["empty modelId", { modelId: "" }],
    ["recordedAt not a day", { recordedAt: "yesterday" }],
  ])("rejects %s", (_label, overrides) => {
    expect(BedrockPriceEntrySchema.safeParse(entry(overrides)).success).toBe(
      false,
    );
  });
});

describe("BedrockPriceTableSchema (Price table - Append-only history)", () => {
  it("accepts one model with several effective moments and two models sharing a moment", () => {
    const table = [
      entry(),
      entry({ effectiveFrom: "2026-10-07T00:00:00Z", cacheRead: 0.15 }),
      entry({ modelId: TITAN, output: undefined }),
    ];
    expect(BedrockPriceTableSchema.safeParse(table).success).toBe(true);
  });

  it("rejects a duplicate (modelId, effectiveFrom) pair", () => {
    const table = [entry(), entry({ input: 4 })];
    expect(BedrockPriceTableSchema.safeParse(table).success).toBe(false);
  });

  it("rejects a table holding an invalid entry", () => {
    expect(
      BedrockPriceTableSchema.safeParse([entry({ input: -1 })]).success,
    ).toBe(false);
  });

  it("accepts an empty table", () => {
    expect(BedrockPriceTableSchema.safeParse([]).success).toBe(true);
  });
});

describe("lookupBedrockPrice (Price table - Lookup; T-CL7)", () => {
  const OLD = entry({ effectiveFrom: "2026-01-01T00:00:00Z", input: 3 });
  const NEW = entry({ effectiveFrom: "2026-10-07T12:00:00Z", input: 2 });
  const OTHER = entry({
    modelId: TITAN,
    effectiveFrom: "2026-01-01T00:00:00Z",
  });
  const table = BedrockPriceTableSchema.parse([NEW, OTHER, OLD]);

  it("returns the entry with the greatest effectiveFrom not after the hour, whatever the table order", () => {
    expect(
      lookupBedrockPrice(table, SONNET, "2026-03-01T00:00:00Z")?.input,
    ).toBe(3);
    expect(
      lookupBedrockPrice(table, SONNET, "2026-12-01T00:00:00Z")?.input,
    ).toBe(2);
  });

  it("treats effectiveFrom as inclusive and splits a day at the hour a change took effect", () => {
    expect(
      lookupBedrockPrice(table, SONNET, "2026-10-07T11:00:00Z")?.input,
    ).toBe(3);
    expect(
      lookupBedrockPrice(table, SONNET, "2026-10-07T12:00:00Z")?.input,
    ).toBe(2);
  });

  it("returns undefined before the earliest entry and for a model with no entry", () => {
    expect(
      lookupBedrockPrice(table, SONNET, "2025-12-31T23:00:00Z"),
    ).toBeUndefined();
    expect(
      lookupBedrockPrice(table, "meta.llama3-70b", "2026-12-01T00:00:00Z"),
    ).toBeUndefined();
    expect(
      lookupBedrockPrice([], SONNET, "2026-12-01T00:00:00Z"),
    ).toBeUndefined();
  });

  it("never mixes models", () => {
    expect(
      lookupBedrockPrice(table, TITAN, "2026-12-01T00:00:00Z")?.modelId,
    ).toBe(TITAN);
  });
});
