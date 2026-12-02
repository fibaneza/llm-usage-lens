import type {
  DatedDailyRollup,
  OverviewResponse,
} from "@llm-usage-lens/shared";

import {
  dailyTrend,
  groupBy,
  modelBreakdown,
  mostUsedModelOf,
  totalsOf,
} from "./common";
import { splitCosts } from "./non-model";

export const DEFAULT_TOP_N = 5;

export function aggregateOverview(
  rollups: readonly DatedDailyRollup[],
  options: { topN?: number } = {},
): OverviewResponse {
  const { cost: totalCost, ...totals } = totalsOf(rollups);
  const byDept = groupBy(rollups, (r) => r.departmentId);
  const topDepartments = [...byDept.entries()]
    .map(([departmentId, list]) => {
      const { cost, priceMissingCount } = totalsOf(list);
      return {
        departmentId,
        departmentName: list[list.length - 1]?.departmentName ?? departmentId,
        cost,
        priceMissingCount,
      };
    })
    .sort((a, b) => b.cost - a.cost)
    .slice(0, options.topN ?? DEFAULT_TOP_N);
  const byModel = modelBreakdown(rollups);
  return {
    ...totals,
    totalCost,
    costFinalized: rollups.every((r) => r.costFinalized),
    activeAccounts: new Set(rollups.map((r) => r.accountId)).size,
    mostUsedModel: mostUsedModelOf(byModel),
    byModel,
    nonModelByCategory: splitCosts(rollups).nonModelByCategory,
    dailyTrend: dailyTrend(rollups),
    topDepartments,
  };
}
