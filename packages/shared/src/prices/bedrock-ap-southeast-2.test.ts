import { describe, expect, it } from "vitest";

import { BEDROCK_PRICES_AP_SOUTHEAST_2 } from "./bedrock-ap-southeast-2";
import { BedrockPriceTableSchema, lookupBedrockPrice } from "./price-table";

// System Architecture - Price table (effective-dated), unit PR1: PR1-D1 (the
// three user-confirmed Claude 5.5 entries; supersedes the CL2 "is empty"
// case) and T-PR3. Numbers are USD per 1M tokens, confirmed by the user on
// 2026-12-09.
const SOURCE =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261208131252/ap-southeast-2/index.json";

const CONFIRMED = [
  {
    modelId: "anthropic.claude-opus-5-5",
    input: 4.4,
    output: 22,
    cacheWrite: 5.5,
    cacheRead: 0.22,
  },
  {
    modelId: "anthropic.claude-sonnet-5-5",
    input: 2.2,
    output: 11,
    cacheWrite: 2.75,
    cacheRead: 0.11,
  },
  {
    modelId: "anthropic.claude-haiku-5-5",
    input: 0.11,
    output: 0.55,
    cacheWrite: 0.1375,
    cacheRead: 0.011,
  },
] as const;

describe("BEDROCK_PRICES_AP_SOUTHEAST_2 (Price table - Location and shape; T-PR3)", () => {
  it("passes the table validation (schema, no duplicate (modelId, effectiveFrom))", () => {
    expect(
      BedrockPriceTableSchema.safeParse(BEDROCK_PRICES_AP_SOUTHEAST_2).success,
    ).toBe(true);
  });

  it.each(CONFIRMED)(
    "$modelId has exactly the user-confirmed numbers (PR1-D1)",
    (confirmed) => {
      const matches = BEDROCK_PRICES_AP_SOUTHEAST_2.filter(
        (entry) => entry.modelId === confirmed.modelId,
      );
      expect(matches).toEqual([
        {
          ...confirmed,
          effectiveFrom: "2026-11-01T00:00:00Z",
          section: "geo-and-in-region",
          region: "ap-southeast-2",
          source: SOURCE,
          recordedAt: "2026-12-09",
        },
      ]);
    },
  );

  it("holds exactly the PR1-D1 and PR1b-D1 models; a model without an entry (Titan) stays priceMissing", () => {
    expect(BEDROCK_PRICES_AP_SOUTHEAST_2.map((e) => e.modelId).sort()).toEqual(
      [...CONFIRMED, ...CONFIRMED_PR1B].map((c) => c.modelId).sort(),
    );
    expect(
      lookupBedrockPrice(
        BEDROCK_PRICES_AP_SOUTHEAST_2,
        "amazon.titan-embed-text-v2:0",
        "2026-12-15T00:00:00Z",
      ),
    ).toBeUndefined();
  });
});

// System Architecture - Price table, PR1b-D1 and PR1b-D3; T-PR6. USD per 1M
// tokens; the numbers are the user's to confirm.
const SOURCE_PR1B_CLAUDE =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261214105736/ap-southeast-2/index.json";
const SOURCE_PR1B_NOVA =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261211204013/ap-southeast-2/index.json";

const CONFIRMED_PR1B = [
  {
    modelId: "anthropic.claude-haiku-4-5-20251001-v1:0",
    input: 1.1,
    output: 5.5,
    cacheWrite: 1.375,
    cacheRead: 0.11,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
  },
  {
    modelId: "anthropic.claude-opus-4-6-v1",
    input: 5.5,
    output: 27.5,
    cacheWrite: 6.875,
    cacheRead: 0.55,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
  },
  {
    modelId: "anthropic.claude-sonnet-4-5-20250929-v1:0",
    input: 3.3,
    output: 16.5,
    cacheWrite: 4.125,
    cacheRead: 0.33,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
  },
  {
    modelId: "anthropic.claude-sonnet-4-6",
    input: 3.3,
    output: 16.5,
    cacheWrite: 4.125,
    cacheRead: 0.33,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
  },
  {
    modelId: "amazon.nova-micro-v1:0",
    input: 0.037,
    output: 0.148,
    cacheRead: 0.00925,
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: SOURCE_PR1B_NOVA,
  },
] as const;

describe("BEDROCK_PRICES_AP_SOUTHEAST_2 PR1b entries (Price table - PR1b-D1, PR1b-D3; T-PR6)", () => {
  it.each(CONFIRMED_PR1B)("$modelId has the PR1b numbers and source", (c) => {
    const matches = BEDROCK_PRICES_AP_SOUTHEAST_2.filter(
      (entry) => entry.modelId === c.modelId,
    );
    expect(matches).toEqual([
      {
        ...c,
        section: "geo-and-in-region",
        region: "ap-southeast-2",
        recordedAt: "2026-12-15",
      },
    ]);
  });

  it("Nova Micro has no cacheWrite rate (PR1b-D2: never invented)", () => {
    const nova = BEDROCK_PRICES_AP_SOUTHEAST_2.find(
      (e) => e.modelId === "amazon.nova-micro-v1:0",
    );
    expect(nova).toBeDefined();
    expect(nova).not.toHaveProperty("cacheWrite");
  });
});
