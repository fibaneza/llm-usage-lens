import { canonicalUsageIdentity } from "@llm-usage-lens/shared";

import type { ModelUsage, TokenCounts } from "../ports";

// Source: docs/specs/2026-05-15-system-architecture.md — "Per-User and
// Per-Service Cost Estimation" and "Proposed collector amendments" item 3
// (_unattributed); Rule 20.14 (canonical byUser keys).
export const UNATTRIBUTED_KEY = "_unattributed";

const ZERO: TokenCounts = { inputTokens: 0, outputTokens: 0, invocations: 0 };

type Share = TokenCounts & { cost: number; costEstimated: true };
type Shares = Record<string, Share>;

const MICRO = 1_000_000;

function share(key: string, counts: TokenCounts, micros: number) {
  return [
    key,
    { ...counts, cost: micros / MICRO, costEstimated: true as const },
  ] as const;
}

// Largest remainder on the 6-decimal grid: the shares, with the _unattributed
// residual, add back to the model cost exactly (stored costs are 6-decimal
// roundings; Lambda Collector Flow step 5).
function split(
  modelCost: number,
  denominator: number,
  entries: Iterable<[string, TokenCounts]>,
): Shares {
  const totalMicros = Math.round(modelCost * MICRO);
  if (denominator <= 0) {
    return totalMicros > 0
      ? Object.fromEntries([share(UNATTRIBUTED_KEY, ZERO, totalMicros)])
      : {};
  }
  const rows: { key: string; counts: TokenCounts; weight: number }[] = [];
  let attributed = 0;
  for (const [key, counts] of entries) {
    const weight = counts.inputTokens + counts.outputTokens;
    attributed += weight;
    rows.push({ key, counts, weight });
  }
  const divisor = Math.max(denominator, attributed);
  if (attributed < divisor) {
    rows.push({
      key: UNATTRIBUTED_KEY,
      counts: ZERO,
      weight: divisor - attributed,
    });
  }

  const total = BigInt(totalMicros);
  const div = BigInt(Math.round(divisor));
  const parts = rows.map((row) => {
    const numerator = BigInt(Math.round(row.weight)) * total;
    return { row, micros: numerator / div, remainder: numerator % div };
  });
  let left = totalMicros - parts.reduce((sum, p) => sum + Number(p.micros), 0);
  const byRemainder = parts
    .map((part, index) => ({ part, index }))
    .sort((a, b) =>
      a.part.remainder === b.part.remainder
        ? a.index - b.index
        : a.part.remainder > b.part.remainder
          ? -1
          : 1,
    );
  for (const { part } of byRemainder) {
    if (left <= 0) break;
    part.micros += 1n;
    left -= 1;
  }

  const out: Shares = {};
  for (const { row, micros } of parts) {
    if (row.key === UNATTRIBUTED_KEY && micros === 0n) continue;
    const [key, value] = share(row.key, row.counts, Number(micros));
    out[key] = value;
  }
  return out;
}

function foldUsers(
  byUser: Record<string, TokenCounts>,
): Map<string, TokenCounts> {
  const folded = new Map<string, TokenCounts>();
  for (const [raw, counts] of Object.entries(byUser)) {
    const { key } = canonicalUsageIdentity(raw);
    const existing = folded.get(key);
    folded.set(
      key,
      existing
        ? {
            inputTokens: existing.inputTokens + counts.inputTokens,
            outputTokens: existing.outputTokens + counts.outputTokens,
            invocations: existing.invocations + counts.invocations,
          }
        : { ...counts },
    );
  }
  return folded;
}

export function splitModelCost(input: {
  modelCost: number;
  usage: ModelUsage;
}): {
  byUser: Shares;
  byService: Shares;
} {
  const { modelCost, usage } = input;
  const denominator = usage.inputTokens + usage.outputTokens;
  return {
    byUser: split(modelCost, denominator, foldUsers(usage.byUser)),
    byService: split(modelCost, denominator, Object.entries(usage.byService)),
  };
}
