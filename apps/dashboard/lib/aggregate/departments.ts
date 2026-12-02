import type {
  DatedDailyRollup,
  DepartmentDetailResponse,
  DepartmentRow,
} from "@llm-usage-lens/shared";

import {
  dailyTrend,
  groupBy,
  modelBreakdown,
  mostUsedModelOf,
  totalsOf,
} from "./common";
import { aggregateUserRows } from "./users";
import { priceMissingModels, splitCosts } from "./non-model";
import { aggregateTeams } from "./teams";

export function aggregateDepartments(
  rollups: readonly DatedDailyRollup[],
): DepartmentRow[] {
  return [...groupBy(rollups, (r) => r.departmentId).entries()]
    .map(([departmentId, list]) => ({
      departmentId,
      departmentName: list[list.length - 1]?.departmentName ?? departmentId,
      ...totalsOf(list),
      ...teamsAndTopModel(list),
    }))
    .sort((a, b) => b.cost - a.cost);
}

export function aggregateDepartmentDetail(
  rollups: readonly DatedDailyRollup[],
  departmentId: string,
  fallbackName = departmentId,
): DepartmentDetailResponse {
  const own = rollups.filter((r) => r.departmentId === departmentId);
  return {
    departmentId,
    departmentName: own[own.length - 1]?.departmentName ?? fallbackName,
    ...totalsOf(own),
    ...teamsAndTopModel(own),
    nonModelByCategory: splitCosts(own).nonModelByCategory,
    teams: aggregateTeams(own),
    dailyTrend: dailyTrend(own),
    topUsers: aggregateUserRows(own).slice(0, TOP_USERS_LIMIT),
    teamTrend: teamTrend(own),
  };
}

const TOP_USERS_LIMIT = 10;

// A team that moved departments counts under each department its rollups name
// (Data Model spec -- Historical Snapshots).
function teamsAndTopModel(
  rollups: readonly DatedDailyRollup[],
): Pick<DepartmentRow, "teamCount" | "topModel"> {
  return {
    teamCount: new Set(rollups.map((r) => r.teamId)).size,
    topModel: mostUsedModelOf(modelBreakdown(rollups)),
  };
}

type TeamDay = { cost: number; flagged: Set<string> };

// Team cost is the rollup cost, which includes the account's non-model charges.
function teamTrend(
  rollups: readonly DatedDailyRollup[],
): DepartmentDetailResponse["teamTrend"] {
  const days = new Map<string, Map<string, TeamDay>>();
  for (const r of rollups) {
    const teams = days.get(r.date) ?? new Map<string, TeamDay>();
    const team = teams.get(r.teamId) ?? { cost: 0, flagged: new Set<string>() };
    team.cost += r.cost;
    for (const model of priceMissingModels([r])) team.flagged.add(model);
    teams.set(r.teamId, team);
    days.set(r.date, teams);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, teams]) => ({
      date,
      // PM-D3: a team with a flagged model that day has no point.
      teams: [...teams.entries()]
        .filter(([, team]) => team.flagged.size === 0)
        .map(([teamId, team]) => ({
          teamId,
          cost: team.cost,
          priceMissingCount: 0,
        })),
    }));
}
