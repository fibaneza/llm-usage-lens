import { lookupBedrockPrice } from "@llm-usage-lens/shared";
import type { BedrockPriceEntry } from "@llm-usage-lens/shared";

// Source: docs/specs/2026-05-15-system-architecture.md — "Today's cost
// fallback" and "Price table (effective-dated)": tokens by type and UTC hour
// times the price in effect at that hour; a gap is priceMissing, never 0.
export type HourlyTokens = {
  accountId: string;
  modelKey: string;
  modelId: string;
  hour: string;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
};

export type TodayEstimate =
  | { priced: true; cost: number; priceEffectiveFrom: string[] }
  | { priced: false; priceMissing: true };

const PER_TOKENS = 1_000_000;
const MISSING: TodayEstimate = { priced: false, priceMissing: true };

export function estimateTodayCost(
  rows: readonly HourlyTokens[],
  prices: readonly BedrockPriceEntry[],
): TodayEstimate {
  let cost = 0;
  const used = new Set<string>();
  for (const row of rows) {
    const tokens = [
      row.inputTokens,
      row.outputTokens,
      row.cacheWriteTokens ?? 0,
      row.cacheReadTokens ?? 0,
    ];
    if (tokens.every((count) => count <= 0)) continue;

    const entry = lookupBedrockPrice(prices, row.modelId, row.hour);
    if (!entry) return MISSING;
    const unitPrices = [
      entry.input,
      entry.output,
      entry.cacheWrite,
      entry.cacheRead,
    ];
    for (const [index, count] of tokens.entries()) {
      if (count <= 0) continue;
      const price = unitPrices[index];
      if (price === undefined) return MISSING;
      cost += (count * price) / PER_TOKENS;
    }
    used.add(entry.effectiveFrom);
  }
  return { priced: true, cost, priceEffectiveFrom: [...used].sort() };
}
