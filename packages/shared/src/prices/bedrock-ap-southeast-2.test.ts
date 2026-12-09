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

  it("holds only the three PR1-D1 models; every other model stays priceMissing", () => {
    expect(BEDROCK_PRICES_AP_SOUTHEAST_2.map((e) => e.modelId).sort()).toEqual(
      CONFIRMED.map((c) => c.modelId).sort(),
    );
    expect(
      lookupBedrockPrice(
        BEDROCK_PRICES_AP_SOUTHEAST_2,
        "amazon.titan-embed-text-v2:0",
        "2026-12-09T00:00:00Z",
      ),
    ).toBeUndefined();
  });
});
