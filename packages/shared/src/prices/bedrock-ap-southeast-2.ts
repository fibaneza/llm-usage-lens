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

// PR1b-D1..D3 (2026-12-15): the models the CL4 capture shows in use. The
// Claude 4.x rows come from a newer versioned FoundationModels offer; Nova
// Micro comes from the AmazonBedrock offer (no cache-write rate, PR1b-D2).
const SOURCE_PR1B_CLAUDE =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261214105736/ap-southeast-2/index.json";
const SOURCE_PR1B_NOVA =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261211204013/ap-southeast-2/index.json";

const commonPr1b = {
  section: "geo-and-in-region",
  region: "ap-southeast-2",
  recordedAt: "2026-12-15",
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
  {
    modelId: "anthropic.claude-haiku-4-5-20251001-v1:0",
    input: 1.1,
    output: 5.5,
    cacheWrite: 1.375,
    cacheRead: 0.11,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
    ...commonPr1b,
  },
  {
    modelId: "anthropic.claude-opus-4-6-v1",
    input: 5.5,
    output: 27.5,
    cacheWrite: 6.875,
    cacheRead: 0.55,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
    ...commonPr1b,
  },
  {
    modelId: "anthropic.claude-sonnet-4-5-20250929-v1:0",
    input: 3.3,
    output: 16.5,
    cacheWrite: 4.125,
    cacheRead: 0.33,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
    ...commonPr1b,
  },
  {
    modelId: "anthropic.claude-sonnet-4-6",
    input: 3.3,
    output: 16.5,
    cacheWrite: 4.125,
    cacheRead: 0.33,
    effectiveFrom: "2026-11-01T00:00:00Z",
    source: SOURCE_PR1B_CLAUDE,
    ...commonPr1b,
  },
  {
    modelId: "amazon.nova-micro-v1:0",
    input: 0.037,
    output: 0.148,
    cacheRead: 0.00925,
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: SOURCE_PR1B_NOVA,
    ...commonPr1b,
  },
];
