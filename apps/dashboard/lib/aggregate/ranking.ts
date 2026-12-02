import type {
  DatedDailyRollup,
  ModelKey,
  RankingQuery,
  RankingRow,
} from "@llm-usage-lens/shared";

import { mergeAttribution } from "./attribution";
import { groupBy } from "./common";
import { priceMissingModels } from "./non-model";

export type RankingSortField = NonNullable<RankingQuery["sortBy"]>;

export type RankingOptions = {
  tab: RankingQuery["tab"];
  model?: ModelKey;
  sortBy?: RankingSortField;
  order: "asc" | "desc";
  limit: number;
};

function entityRow(
  id: string,
  name: string,
  list: readonly DatedDailyRollup[],
  model: ModelKey | undefined,
): RankingRow {
  const row: RankingRow = {
    id,
    name,
    cost: 0,
    costEstimated: false,
    inputTokens: 0,
    outputTokens: 0,
    invocations: 0,
  };
  let entries = 0;
  let flaggedEntries = 0;
  for (const r of list) {
    if (model) {
      const usage = r.models[model];
      if (!usage) continue;
      entries += 1;
      if (usage.priceMissing) flaggedEntries += 1;
      row.cost += usage.cost;
      row.inputTokens += usage.inputTokens;
      row.outputTokens += usage.outputTokens;
      row.invocations += usage.invocations;
    } else {
      row.cost += r.cost;
      row.inputTokens += r.inputTokens;
      row.outputTokens += r.outputTokens;
      row.invocations += r.invocations;
    }
  }
  // PM-D1 (one model: every entry flagged) and PM-D6 (a sum counts the flagged
  // models of the same rollups).
  if (model) {
    if (entries > 0 && flaggedEntries === entries) row.priceMissing = true;
    else if (flaggedEntries > 0) row.priceMissingCount = 1;
  } else {
    row.priceMissingCount = priceMissingModels(list).size;
  }
  return row;
}

function candidates(
  rollups: readonly DatedDailyRollup[],
  { tab, model }: RankingOptions,
): RankingRow[] {
  if (tab === "departments" || tab === "teams") {
    const idOf = (r: DatedDailyRollup) =>
      tab === "departments" ? r.departmentId : r.teamId;
    const nameOf = (r: DatedDailyRollup) =>
      tab === "departments" ? r.departmentName : r.teamName;
    return [...groupBy(rollups, idOf).entries()]
      .filter(([, list]) => !model || list.some((r) => r.models[model]))
      .map(([id, list]) => {
        // Rollups load in ascending day order; the latest carries the current
        // name (Data Model -- Historical Snapshots for Department/Team Names).
        const latest = list[list.length - 1];
        return entityRow(id, latest ? nameOf(latest) : id, list, model);
      });
  }
  const field = tab === "users" ? "byUser" : "byService";
  return [...mergeAttribution(rollups, field, model).entries()].map(
    ([id, row]) => ({ id, name: id, ...row }),
  );
}

export function rankEntities(
  rollups: readonly DatedDailyRollup[],
  options: RankingOptions,
): RankingRow[] {
  const sortBy = options.sortBy ?? "cost";
  const direction = options.order === "asc" ? 1 : -1;
  return candidates(rollups, options)
    .sort(
      (a, b) =>
        Number(a.priceMissing === true) - Number(b.priceMissing === true) ||
        direction * (a[sortBy] - b[sortBy]),
    )
    .slice(0, options.limit);
}
