import type {
  DailyTrendPoint,
  DatedDailyRollup,
  ModelBreakdown,
  ModelKey,
  Totals,
} from "@llm-usage-lens/shared";

import {
  modelCostOf,
  nonModelCostOf,
  priceMissingModels,
  splitCosts,
} from "./non-model";

export function totalsOf(rollups: readonly DatedDailyRollup[]): Totals {
  const { modelCost, nonModelCost, priceMissingCount } = splitCosts(rollups);
  let inputTokens = 0;
  let outputTokens = 0;
  let invocations = 0;
  for (const r of rollups) {
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    invocations += r.invocations;
  }
  return {
    cost: modelCost + nonModelCost,
    modelCost,
    nonModelCost,
    inputTokens,
    outputTokens,
    invocations,
    priceMissingCount,
  };
}

export function groupBy<K>(
  rollups: readonly DatedDailyRollup[],
  keyOf: (r: DatedDailyRollup) => K,
): Map<K, DatedDailyRollup[]> {
  const groups = new Map<K, DatedDailyRollup[]>();
  for (const r of rollups) {
    const key = keyOf(r);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  return groups;
}

// UTC days sort lexicographically (YYYY-MM-DD).
export function dailyTrend(
  rollups: readonly DatedDailyRollup[],
): DailyTrendPoint[] {
  const points = new Map<string, DailyTrendPoint>();
  const flaggedByDay = new Map<string, Set<string>>();
  for (const r of rollups) {
    const modelCost = modelCostOf(r);
    const nonModelCost = nonModelCostOf(r);
    const point = points.get(r.date) ?? {
      date: r.date,
      cost: 0,
      modelCost: 0,
      nonModelCost: 0,
      byModel: {},
      priceMissingCount: 0,
    };
    for (const [model, usage] of Object.entries(r.models) as [
      ModelKey,
      DatedDailyRollup["models"][ModelKey] & object,
    ][]) {
      // PM-D3: a model with no price is absent from the point, not zero.
      if (usage.priceMissing) continue;
      point.byModel[model] = (point.byModel[model] ?? 0) + usage.cost;
    }
    point.priceMissingCount = flaggedFor(flaggedByDay, r).size;
    point.modelCost += modelCost;
    point.nonModelCost += nonModelCost;
    point.cost += modelCost + nonModelCost;
    points.set(r.date, point);
  }
  return [...points.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function flaggedFor(
  byDay: Map<string, Set<string>>,
  rollup: DatedDailyRollup,
): Set<string> {
  const day = byDay.get(rollup.date) ?? new Set<string>();
  for (const model of priceMissingModels([rollup])) day.add(model);
  byDay.set(rollup.date, day);
  return day;
}

export function modelBreakdown(
  rollups: readonly DatedDailyRollup[],
): ModelBreakdown[] {
  const rows = new Map<ModelKey, ModelBreakdown>();
  const entries = new Map<ModelKey, { total: number; flagged: number }>();
  for (const r of rollups) {
    for (const [model, usage] of Object.entries(r.models) as [
      ModelKey,
      DatedDailyRollup["models"][ModelKey] & object,
    ][]) {
      const row = rows.get(model) ?? {
        model,
        cost: 0,
        inputTokens: 0,
        outputTokens: 0,
        invocations: 0,
      };
      row.cost += usage.cost;
      const count = entries.get(model) ?? { total: 0, flagged: 0 };
      count.total += 1;
      if (usage.priceMissing) count.flagged += 1;
      entries.set(model, count);
      row.inputTokens += usage.inputTokens;
      row.outputTokens += usage.outputTokens;
      row.invocations += usage.invocations;
      rows.set(model, row);
    }
  }
  // PM-D1: a model is missing only when every entry is flagged; a partly priced
  // one keeps its priced sum and is incomplete (PM1 review ruling, 2026-12-02).
  for (const [model, row] of rows) {
    const count = entries.get(model);
    if (!count || count.flagged === 0) continue;
    if (count.flagged === count.total) row.priceMissing = true;
    else row.priceMissingCount = 1;
  }
  return [...rows.values()].sort(
    (a, b) =>
      Number(a.priceMissing === true) - Number(b.priceMissing === true) ||
      b.cost - a.cost,
  );
}

// The model with the most invocations, or null when none has any. A tie keeps
// the first model in `models` order (strictly greater wins), so Overview and
// the departments cards agree (Data Model spec -- Zod Validation Schemas).
export function mostUsedModelOf(
  models: readonly ModelBreakdown[],
): ModelKey | null {
  let mostUsed: ModelKey | null = null;
  let mostInvocations = 0;
  for (const m of models) {
    if (m.invocations > mostInvocations) {
      mostInvocations = m.invocations;
      mostUsed = m.model;
    }
  }
  return mostUsed;
}
