import { z } from "zod";

import { COLLECTOR_REGION } from "../region";
import { UtcDaySchema, UtcIso8601Schema } from "../schemas/primitives";

// Source: docs/specs/2026-05-15-system-architecture.md — "Price table
// (effective-dated)": USD per 1M tokens, one entry per base model id and
// effective moment, append-only.
const pricePerMillion = z.number().nonnegative();

export const BedrockPriceEntrySchema = z.object({
  modelId: z.string().min(1),
  effectiveFrom: UtcIso8601Schema,
  input: pricePerMillion,
  output: pricePerMillion.optional(),
  cacheWrite: pricePerMillion.optional(),
  cacheRead: pricePerMillion.optional(),
  section: z.literal("geo-and-in-region"),
  region: z.literal(COLLECTOR_REGION),
  source: z.string().min(1),
  recordedAt: UtcDaySchema,
  note: z.string().optional(),
});

export type BedrockPriceEntry = z.infer<typeof BedrockPriceEntrySchema>;

export const BedrockPriceTableSchema = z
  .array(BedrockPriceEntrySchema)
  .superRefine((table, ctx) => {
    const seen = new Set<string>();
    table.forEach((entry, index) => {
      const key = `${entry.modelId}\u0000${Date.parse(entry.effectiveFrom)}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: "duplicate (modelId, effectiveFrom) pair",
          path: [index],
        });
      }
      seen.add(key);
    });
  });

/** The entry with the greatest `effectiveFrom` not after `hour` (inclusive). */
export function lookupBedrockPrice(
  table: readonly BedrockPriceEntry[],
  modelId: string,
  hour: string,
): BedrockPriceEntry | undefined {
  const at = Date.parse(hour);
  let best: BedrockPriceEntry | undefined;
  let bestAt = -Infinity;
  for (const entry of table) {
    if (entry.modelId !== modelId) continue;
    const from = Date.parse(entry.effectiveFrom);
    if (from <= at && from > bestAt) {
      best = entry;
      bestAt = from;
    }
  }
  return best;
}
