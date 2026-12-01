import { MODEL_KEYS } from "@llm-usage-lens/shared";
import type { BedrockPriceEntry, ModelKey } from "@llm-usage-lens/shared";

import type { AccountDayUsage, ModelUsage } from "../ports";
import type { AccountDayCost } from "./cost";
import { estimateTodayCost } from "./fallback";
import type { HourlyTokens } from "./fallback";

// Source: docs/specs/2026-05-15-system-architecture.md — "Three-source merge
// rules", "Two-Day Refresh Strategy" and "Today's cost fallback".
export type MergedModel = {
  cost?: number;
  costEstimated: boolean;
  priceEffectiveFrom?: string[];
  priceMissing?: true;
  rawModelIds?: string[];
  usage: ModelUsage;
};

export type MergedAccountDay = {
  accountId: string;
  date: string;
  costFinalized: boolean;
  models: Partial<Record<ModelKey, MergedModel>>;
  nonModel: AccountDayCost["nonModel"];
};

export type MergeInput = {
  accountId: string;
  date: string;
  now: Date;
  cost: AccountDayCost | undefined;
  cloudWatch: AccountDayUsage | undefined;
  cloudTrail: AccountDayUsage | undefined;
  hourly: readonly HourlyTokens[];
  prices: readonly BedrockPriceEntry[];
};

const isModelKey = (key: string): key is ModelKey =>
  (MODEL_KEYS as readonly string[]).includes(key);

const utcDay = (instant: Date | string): string =>
  new Date(instant).toISOString().slice(0, 10);

export function mergeAccountDay(input: MergeInput): MergedAccountDay {
  const today = utcDay(input.now);
  if (input.date > today) {
    throw new RangeError(`Cannot merge ${input.date}: after today (${today})`);
  }
  const costFinalized = input.date < today;

  const keys = new Set<ModelKey>(
    Object.keys(input.cost?.models ?? {}).filter(isModelKey),
  );
  for (const key of Object.keys(input.cloudWatch?.models ?? {})) {
    if (isModelKey(key)) keys.add(key);
  }

  const models: MergedAccountDay["models"] = {};
  for (const key of keys) {
    const costEntry = input.cost?.models[key];
    const cw = input.cloudWatch?.models[key];
    const usage: ModelUsage = {
      inputTokens: cw?.inputTokens ?? 0,
      outputTokens: cw?.outputTokens ?? 0,
      invocations: cw?.invocations ?? 0,
      byUser: input.cloudTrail?.models[key]?.byUser ?? {},
      byService: input.cloudTrail?.models[key]?.byService ?? {},
    };
    const rawModelIds =
      key === "other" && costEntry
        ? { rawModelIds: costEntry.rawUsageTypes }
        : {};

    // Yesterday and earlier are never token-priced (Today's cost fallback).
    const exact = costEntry !== undefined && costEntry.cost > 0;
    if (costFinalized || exact) {
      models[key] = {
        cost: costEntry?.cost ?? 0,
        costEstimated: false,
        ...rawModelIds,
        usage,
      };
      continue;
    }

    // Today, no Cost Explorer cost for this model: per-model fallback.
    const rows = input.hourly.filter(
      (row) =>
        row.accountId === input.accountId &&
        row.modelKey === key &&
        utcDay(row.hour) === input.date,
    );
    const hasTokens = usage.inputTokens + usage.outputTokens > 0;
    if (rows.length === 0 && !hasTokens) {
      models[key] = {
        cost: costEntry?.cost ?? 0,
        costEstimated: false,
        ...rawModelIds,
        usage,
      };
      continue;
    }
    // Tokens with no hourly rows cannot be priced: never 0 (Price table — Gaps).
    const estimate =
      rows.length === 0
        ? ({ priced: false, priceMissing: true } as const)
        : estimateTodayCost(rows, input.prices);
    models[key] = estimate.priced
      ? {
          cost: estimate.cost,
          costEstimated: true,
          priceEffectiveFrom: estimate.priceEffectiveFrom,
          ...rawModelIds,
          usage,
        }
      : { costEstimated: true, priceMissing: true, ...rawModelIds, usage };
  }

  return {
    accountId: input.accountId,
    date: input.date,
    costFinalized,
    models,
    nonModel: input.cost?.nonModel ?? {},
  };
}
