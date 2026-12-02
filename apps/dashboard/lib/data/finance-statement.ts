import "server-only";

import { randomUUID } from "node:crypto";

import { auditCategory, runBounded } from "@llm-usage-lens/shared";
import type { AuditRecord, DatedDailyRollup } from "@llm-usage-lens/shared";

import { loadRangeRollups, utcDaysInRange } from "@/lib/api/load-range-rollups";
import { toCsv } from "@/lib/csv";
import { appendAuditRecord } from "@/lib/data/access/audit";
import { deliverAuditLine } from "@/lib/data/access/audit-delivery";
import { listTeamLinks } from "@/lib/data/litellm/team-links";
import { isLiteLLMConfigured, LiteLLMError } from "@/lib/litellm/client";
import type { LiteLLMSide } from "@/lib/litellm/combined";
import { computeOrganisation, computeTeam } from "@/lib/litellm/combined";
import { loadGateway, readTeamSide } from "@/lib/litellm/combined-data";
import {
  LiteLLMOperationRefused,
  LiteLLMRouteNotAllowed,
} from "@/lib/litellm/gateway";
import type { CallBudget } from "@/lib/litellm/member-sum";
import {
  computeMemberSum,
  MAX_MEMBERS,
  MemberSumOverBudget,
  MemberSumTooManyMembers,
  worstCaseCalls,
} from "@/lib/litellm/member-sum";
import { listAllTeamMemberOids } from "@/lib/data/access/team-member-lookup";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)": Rows,
// Columns, CSV safety, LiteLLM reads; T-L8-2, T-L8-4, T-L8-5, T-L8-7; LT45
// (a lead's statement holds only LiteLLM figures; Q-R6-3); shared contract 9.
// The caller passes the scope-filtered teams; nothing here is cached by role
// (Rule 60.10): the cached reads are shared and the shape is chosen after them.

export type StatementTeam = {
  teamId: string;
  teamName: string;
  departmentId: string;
  departmentName: string;
};

export type StatementRow = {
  month: string;
  department: string;
  team: string;
  rowType: "team" | "department" | "total";
  bedrockCostUsd: number | null;
  bedrockDaysFinalised: number | null;
  daysInMonth: number;
  provisional: boolean | null;
  litellmReportedUsd: number | null;
  litellmSource: "team" | "member-sum" | "none";
  combinedUsd: number | null;
  gatewayReconciliationUsd: number | null;
  note: string;
};

const READ_CONCURRENCY = 5;
// The request-wide cap on LiteLLM calls, as the organisation page (LD34).
const DEFAULT_READ_BUDGET = 200;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

type Figure = {
  value: number | null;
  source: StatementRow["litellmSource"];
  note: string;
};

function monthRange(month: string) {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return {
    startDate: `${month}-01`,
    endDate: `${month}-${String(last).padStart(2, "0")}`,
  };
}

const unavailable = (source: Figure["source"]) => ({
  figure: {
    value: null,
    source,
    note: "LiteLLM unavailable",
  } satisfies Figure,
  side: { kind: "not-linked" } satisfies LiteLLMSide,
});

const overBudget = () => ({
  figure: {
    value: null,
    source: "none",
    note: "Read budget exceeded",
  } satisfies Figure,
  side: { kind: "not-linked" } satisfies LiteLLMSide,
});

// Only a LiteLLM failure or the read budget becomes an empty cell with its
// reason; anything else (DynamoDB, a bug) propagates to the route (Rule 60.17).
function isLiteLLMFailure(error: unknown): boolean {
  return (
    error instanceof LiteLLMError ||
    error instanceof LiteLLMOperationRefused ||
    error instanceof LiteLLMRouteNotAllowed
  );
}

type Read = { figure: Figure; side: LiteLLMSide };

// A linked team's LiteLLM-reported spend. A failure leaves the figure empty
// with the reason, never fails the download.
async function linkedFigure(
  litellmTeamId: string,
  range: { startDate: string; endDate: string },
): Promise<Read> {
  try {
    const side = await readTeamSide(litellmTeamId, range);
    const rows = side.kind === "rows" ? side.rows : [];
    const value = rows.reduce((s, r) => s + (r.metrics?.spend ?? 0), 0);
    return { figure: { value, source: "team", note: "" }, side };
  } catch (error) {
    if (!isLiteLLMFailure(error)) throw error;
    return unavailable("team");
  }
}

// An unlinked team's member sum, its membership already read. The team's worst
// case is reserved before it is summed; a team over the budget has no figure.
async function memberSumFigure(input: {
  teamId: string;
  oids: string[];
  range: { startDate: string; endDate: string };
  budget: CallBudget;
}): Promise<Read> {
  const { teamId, oids, range, budget } = input;
  if (oids.length > MAX_MEMBERS) return overBudget();
  if ((await worstCaseCalls(oids)) > budget.remaining) return overBudget();
  try {
    const sum = await computeMemberSum({
      teamId,
      memberOids: oids,
      ...range,
      perUserCostHidden: false,
      budget,
    });
    if (sum.coverage.matched === 0) {
      // No member has a LiteLLM figure: the sum is absent, not 0 (empty cell).
      return {
        figure: {
          value: null,
          source: "member-sum",
          note: "No member matched in LiteLLM",
        },
        side: { kind: "not-linked" },
      };
    }
    const partial = sum.coverage.matched < sum.coverage.members;
    return {
      figure: {
        value: sum.total,
        source: "member-sum",
        note: partial
          ? `${sum.coverage.matched} of ${sum.coverage.members} members matched`
          : "",
      },
      side: { kind: "rows", rows: [{ metrics: { spend: sum.total } }] },
    };
  } catch (error) {
    if (
      error instanceof MemberSumOverBudget ||
      error instanceof MemberSumTooManyMembers
    ) {
      return overBudget();
    }
    if (!isLiteLLMFailure(error)) throw error;
    return unavailable("member-sum");
  }
}

function finalisedFigures(
  rollups: readonly DatedDailyRollup[],
  days: readonly string[],
) {
  let cost = 0;
  const open = new Set<string>();
  const seen = new Set<string>();
  for (const r of rollups) {
    seen.add(r.date);
    if (r.costFinalized) cost += r.cost;
    else open.add(r.date);
  }
  const finalised = days.filter((d) => seen.has(d) && !open.has(d)).length;
  return {
    cost: round6(cost),
    daysFinalised: finalised,
    provisional: finalised < days.length,
  };
}

function sumPresent(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0
    ? null
    : round6(present.reduce((s, v) => s + v, 0));
}

function aggregate(
  base: Pick<StatementRow, "month" | "daysInMonth" | "department" | "team">,
  rowType: "department" | "total",
  rows: readonly StatementRow[],
): StatementRow {
  const without = rows.filter((r) => r.litellmReportedUsd === null).length;
  const provisionals = rows
    .map((r) => r.provisional)
    .filter((p): p is boolean => p !== null);
  const reported = rows.some((r) => r.litellmReportedUsd !== null);
  return {
    ...base,
    rowType,
    bedrockCostUsd: sumPresent(rows.map((r) => r.bedrockCostUsd)),
    bedrockDaysFinalised: null,
    provisional: provisionals.length === 0 ? null : provisionals.some(Boolean),
    litellmReportedUsd: sumPresent(rows.map((r) => r.litellmReportedUsd)),
    litellmSource: reported ? "team" : "none",
    combinedUsd: sumPresent(rows.map((r) => r.combinedUsd)),
    gatewayReconciliationUsd: sumPresent(
      rows.map((r) => r.gatewayReconciliationUsd),
    ),
    note:
      without === 0
        ? ""
        : `${without} ${without === 1 ? "team" : "teams"} without a figure`,
  };
}

export async function buildStatement(input: {
  month: string;
  teams: readonly StatementTeam[];
  caller: "organisation" | "lead";
  readBudget?: number;
}): Promise<StatementRow[]> {
  const { month, teams, caller } = input;
  const readBudget = input.readBudget ?? DEFAULT_READ_BUDGET;
  const range = monthRange(month);
  const days = utcDaysInRange(range.startDate, range.endDate);
  const organisation = caller === "organisation";

  const [rollups, gateway, configured, links] = await Promise.all([
    organisation
      ? loadRangeRollups(range.startDate, range.endDate)
      : Promise.resolve([] as DatedDailyRollup[]),
    loadGateway(),
    isLiteLLMConfigured(),
    listTeamLinks(),
  ]);
  const linkOf = new Map(links.map((l) => [l.teamId, l.litellmTeamId]));

  // LiteLLM reads. The linked-team reads are fixed and never skipped; each
  // counts 1 against the budget. The unlinked teams are sized by membership
  // and summed smallest first, so the same month gives the same file (LD34).
  const reads = new Map<string, Read>();
  if (configured) {
    const linked = teams.flatMap((t) => {
      const litellmTeamId = linkOf.get(t.teamId);
      return litellmTeamId === undefined ? [] : [{ team: t, litellmTeamId }];
    });
    const unlinked = teams.filter((t) => !linkOf.has(t.teamId));
    const budget = { remaining: Math.max(0, readBudget - linked.length) };
    await runBounded(linked, READ_CONCURRENCY, async (l) => {
      reads.set(l.team.teamId, await linkedFigure(l.litellmTeamId, range));
    });
    const sized: { team: StatementTeam; oids: string[] }[] = [];
    await runBounded(unlinked, READ_CONCURRENCY, async (team) => {
      sized.push({ team, oids: await listAllTeamMemberOids(team.teamId) });
    });
    sized.sort(
      (a, b) =>
        a.oids.length - b.oids.length ||
        a.team.teamName.localeCompare(b.team.teamName, "en") ||
        a.team.teamId.localeCompare(b.team.teamId, "en"),
    );
    for (const { team, oids } of sized) {
      reads.set(
        team.teamId,
        await memberSumFigure({ teamId: team.teamId, oids, range, budget }),
      );
    }
  }
  const notConfigured: Read = {
    figure: { value: null, source: "none", note: "LiteLLM not configured" },
    side: { kind: "not-configured" },
  };

  const teamRows = teams.map((team) => {
    const own = rollups.filter((r) => r.teamId === team.teamId);
    const { figure, side } = reads.get(team.teamId) ?? notConfigured;

    let bedrockCostUsd: number | null = null;
    let bedrockDaysFinalised: number | null = null;
    let provisional: boolean | null = null;
    let combinedUsd: number | null = null;
    let gatewayReconciliationUsd: number | null = null;
    const notes: string[] = figure.note ? [figure.note] : [];
    if (organisation) {
      const fin = finalisedFigures(own, days);
      bedrockCostUsd = fin.cost;
      bedrockDaysFinalised = fin.daysFinalised;
      provisional = fin.provisional;
      if (figure.value !== null) {
        if (gateway.configured) {
          combinedUsd = computeTeam({
            teamId: team.teamId,
            rollups: own,
            gateway,
            litellm: side,
          }).combined;
          gatewayReconciliationUsd =
            computeOrganisation({ rollups: own, gateway, litellm: side })
              .reconciliation?.difference ?? null;
        } else {
          notes.push("Gateway not configured");
        }
      }
    }
    const row: StatementRow = {
      month,
      department: team.departmentName,
      team: team.teamName,
      rowType: "team",
      bedrockCostUsd,
      bedrockDaysFinalised,
      daysInMonth: days.length,
      provisional,
      litellmReportedUsd: figure.value === null ? null : round6(figure.value),
      litellmSource: figure.value === null ? "none" : figure.source,
      combinedUsd,
      gatewayReconciliationUsd,
      note: notes.join("; "),
    };
    return { row, departmentId: team.departmentId };
  });
  if (!organisation) return teamRows.map((t) => t.row);

  const base = { month, daysInMonth: days.length };
  const departments = new Map<string, string>();
  for (const t of teams) departments.set(t.departmentId, t.departmentName);
  const plain = teamRows.map((t) => t.row);
  const departmentRows = [...departments].map(([id, name]) =>
    aggregate(
      { ...base, department: name, team: "" },
      "department",
      teamRows.filter((t) => t.departmentId === id).map((t) => t.row),
    ),
  );
  return [
    ...plain,
    ...departmentRows,
    aggregate({ ...base, department: "", team: "" }, "total", plain),
  ];
}

const money = (n: number | null) => (n === null ? "" : n.toFixed(6));

const COLUMNS = [
  { header: "month", value: (r: StatementRow) => r.month },
  { header: "department", value: (r: StatementRow) => r.department },
  { header: "team", value: (r: StatementRow) => r.team },
  { header: "row_type", value: (r: StatementRow) => r.rowType },
  {
    header: "bedrock_cost_usd",
    value: (r: StatementRow) => money(r.bedrockCostUsd),
  },
  {
    header: "bedrock_days_finalised",
    value: (r: StatementRow) => r.bedrockDaysFinalised ?? "",
  },
  { header: "days_in_month", value: (r: StatementRow) => r.daysInMonth },
  {
    header: "provisional",
    value: (r: StatementRow) =>
      r.provisional === null ? "" : String(r.provisional),
  },
  {
    header: "litellm_reported_usd",
    value: (r: StatementRow) => money(r.litellmReportedUsd),
  },
  { header: "litellm_source", value: (r: StatementRow) => r.litellmSource },
  { header: "combined_usd", value: (r: StatementRow) => money(r.combinedUsd) },
  {
    header: "gateway_reconciliation_usd",
    value: (r: StatementRow) => money(r.gatewayReconciliationUsd),
  },
  { header: "note", value: (r: StatementRow) => r.note },
];

export const STATEMENT_HEADERS: string[] = COLUMNS.map((c) => c.header);

export function statementCsv(rows: readonly StatementRow[]): string {
  return toCsv(COLUMNS, [...rows]);
}

// One finance.statement.download success record per download. A failed write
// throws, so the caller fails the download rather than serving it unaudited.
export async function recordStatementDownload(
  actor: string,
  month: string,
  scope: "organisation" | string[],
  rowCount: number,
): Promise<void> {
  const action = "finance.statement.download";
  const record: AuditRecord = {
    actor,
    action,
    category: auditCategory(action, "success"),
    result: "success",
    timestamp: new Date().toISOString(),
    requestId: randomUUID(),
    target: { type: "finance-statement", id: month },
    after: { month, scope, rowCount },
  };
  await appendAuditRecord(record);
  await deliverAuditLine(record);
}
