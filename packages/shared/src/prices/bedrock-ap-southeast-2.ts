import type { BedrockPriceEntry } from "./price-table";

// System Architecture — Price table (unit CL2, 2026-12-01): no production
// entry until a person adds entries from the pricing page; every token-priced
// model is priceMissing until then.
export const BEDROCK_PRICES_AP_SOUTHEAST_2: readonly BedrockPriceEntry[] = [];
