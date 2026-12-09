import type { BedrockPriceEntry } from "./price-table";

// System Architecture — Price table, PR1-D1 (2026-12-09): the Claude 5.5
// models, numbers confirmed by the user against the pricing page. Entries are
// append-only; add a new one, never edit. Every other model stays priceMissing.
const SOURCE =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261208131252/ap-southeast-2/index.json";

const common = {
  effectiveFrom: "2026-11-01T00:00:00Z",
  section: "geo-and-in-region",
  region: "ap-southeast-2",
  source: SOURCE,
  recordedAt: "2026-12-09",
} as const;

export const BEDROCK_PRICES_AP_SOUTHEAST_2: readonly BedrockPriceEntry[] = [
  {
    modelId: "anthropic.claude-opus-5-5",
    input: 4.4,
    output: 22,
    cacheWrite: 5.5,
    cacheRead: 0.22,
    ...common,
  },
  {
    modelId: "anthropic.claude-sonnet-5-5",
    input: 2.2,
    output: 11,
    cacheWrite: 2.75,
    cacheRead: 0.11,
    ...common,
  },
  {
    modelId: "anthropic.claude-haiku-5-5",
    input: 0.11,
    output: 0.55,
    cacheWrite: 0.1375,
    cacheRead: 0.011,
    ...common,
  },
];
