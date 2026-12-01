import { canonicalUsageIdentity } from "@llm-usage-lens/shared";

import type { ModelUsage, TokenCounts } from "../ports";
import { round6 } from "./round";

// Source: docs/specs/2026-05-15-system-architecture.md — "Per-User and
// Per-Service Cost Estimation" and "Proposed collector amendments" item 3
// (_unattributed); Rule 20.14 (canonical byUser keys).
export const UNATTRIBUTED_KEY = "_unattributed";

type Share = TokenCounts & { cost: number; costEstimated: true };
type Shares = Record<string, Share>;

function split(
  modelCost: number,
  denominator: number,
  entries: Iterable<[string, TokenCounts]>,
): Shares {
  if (denominator <= 0) {
    return modelCost > 0
      ? {
          [UNATTRIBUTED_KEY]: {
            cost: round6(modelCost),
            costEstimated: true,
            inputTokens: 0,
            outputTokens: 0,
            invocations: 0,
          },
        }
      : {};
  }
  const out: Shares = {};
  let attributed = 0;
  for (const [key, counts] of entries) {
    const cost = round6(
      ((counts.inputTokens + counts.outputTokens) / denominator) * modelCost,
    );
    attributed += cost;
    out[key] = { ...counts, cost, costEstimated: true };
  }
  const residual = round6(modelCost - attributed);
  if (residual > 0) {
    out[UNATTRIBUTED_KEY] = {
      cost: residual,
      costEstimated: true,
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
    };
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
