import { DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { afterEach, describe, expect, it, vi } from "vitest";

import { computeTeam } from "@/lib/litellm/combined";
import type { DatedDailyRollup } from "@llm-usage-lens/shared";
import { createFakeLiteLLM } from "@/test/fakes/fake-litellm";
import { combinedHandler, dailyRow } from "@/test/fakes/fake-litellm-combined";
import { buildRollup } from "@/test/fixtures/rollup-builder";
import {
  LTEAM,
  installFake,
  setupViewsSuite,
  stubLiteLLMEnv,
} from "@/test/fakes/fake-litellm-views";
import { storeGateway } from "@/test/support/litellm-combined-support";
import { csvRecords, parseCsv } from "@/test/support/csv-test-support";
import {
  SCENARIO,
  SCENARIO_FAKE,
  TEAM_DAILY_SPEND,
  installMemberSumFake,
  seedLinkedMembers,
  seedScenario,
} from "@/test/support/member-sum-support";
import {
  TEST_TABLE_NAME,
  loadFixtures,
  testDoc,
} from "@/test/support/test-support";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)": Rows,
// Columns, CSV safety, LiteLLM reads; tests T-L8-2 (totals), T-L8-4
// (provisional), T-L8-5 (CSV), T-L8-7 (LiteLLM unavailable / gateway not
// configured / unlinked member-sum), threat LT45 (a lead's statement holds only
// LiteLLM figures) and T-L8-3's data half; Q-R6-3; shared contract 9 and 5;
// Rules 60.10 (no per-role cache), 60.22 (DynamoDB Local, fake LiteLLM only).
//
// Contract for the developer (apps/dashboard/lib/data/finance-statement.ts,
// server-only; it composes loadRangeRollups, listTeamLinks / readTeamSide,
// computeMemberSum, loadGateway and computeTeam / computeOrganisation, and adds
// only the finalised-days-only Bedrock sum):
//   buildStatement({ month: "YYYY-MM", teams: StatementTeam[],
//                    caller: "organisation" | "lead" }): Promise<StatementRow[]>
//   StatementTeam = { teamId, teamName, departmentId, departmentName }   (the
//     route passes the scope-filtered list; the module links by teamId)
//   StatementRow = { month, department, team, rowType: "team"|"department"|
//     "total", bedrockCostUsd: number|null, bedrockDaysFinalised: number|null,
//     daysInMonth: number, provisional: boolean|null, litellmReportedUsd:
//     number|null, litellmSource: "team"|"member-sum"|"none", combinedUsd:
//     number|null, gatewayReconciliationUsd: number|null, note: string }
//   Order: every team row, then one department row per department, then one
//   total row (organisation only). A department row has team "" and the
//   department name; the total row has both "". A lead gets team rows only;
//   its bedrock, days finalised, provisional, combined and reconciliation
//   cells are null (a lead has no Bedrock view of its teams). An absent figure
//   is null, never 0. Never throws for LiteLLM or member-sum failures.
//   A team row's gatewayReconciliationUsd is
//   computeOrganisation({ rollups: the team's, gateway, litellm }).
//   reconciliation.difference; a department or total figure is the sum of the
//   present cells of its rows (null when none is present).
//   STATEMENT_HEADERS: string[] (the 13 spec columns, in spec order);
//   statementCsv(rows): string = toCsv of those columns; money six decimals.
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

// A non-LiteLLM read failure (a DynamoDB error) for the L8 r1 "Errors" cases.
const failure = vi.hoisted(() => ({ members: false }));
vi.mock("@/lib/data/access/team-member-lookup", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/data/access/team-member-lookup")
    >();
  return {
    ...actual,
    listAllTeamMemberOids: (
      ...args: Parameters<typeof actual.listAllTeamMemberOids>
    ) =>
      failure.members
        ? Promise.reject(
            Object.assign(new Error("simulated DynamoDB throttling"), {
              name: "ProvisionedThroughputExceededException",
            }),
          )
        : actual.listAllTeamMemberOids(...args),
  };
});

const state = setupViewsSuite();
afterEach(() => {
  failure.members = false;
});

const MONTH = "2026-09"; // 30 days, past the frozen clock of 2026-11-14
const DAYS = Array.from({ length: 30 }, (_, i) => i + 1);
const date = (d: number) => `${MONTH}-${String(d).padStart(2, "0")}`;
const GATEWAY_ACCOUNT = "000000000003"; // team-c's account: all of it is gateway slice

const ENG = { departmentId: "dept-eng", departmentName: "Engineering" };
const OPS = { departmentId: "dept-ops", departmentName: "Ops" };
const TEAM_A = { teamId: "team-a", teamName: "A", ...ENG };
const TEAM_B = { teamId: "team-b", teamName: "B", ...ENG };
const TEAM_C = { teamId: "team-c", teamName: "C", ...OPS };
const TEAM_U = { teamId: "team-u", teamName: "U", ...ENG }; // never linked
const TEAM_V = { teamId: "team-v", teamName: "V", ...ENG }; // unlinked, one linked member
const ALL = [TEAM_A, TEAM_B, TEAM_C, TEAM_U];

function days(
  account: string,
  team: typeof TEAM_A,
  cost: number,
  dayList: number[],
  unfinalised: number[] = [],
  unfinalisedCost = cost,
) {
  return dayList.map((d) => ({
    ...buildRollup({
      date: date(d),
      accountId: account,
      ...team,
      models: {
        "claude-sonnet": {
          cost: unfinalised.includes(d) ? unfinalisedCost : cost,
        },
      },
    }),
    costFinalized: !unfinalised.includes(d),
  }));
}

// Hand-computed month (September 2026, 30 days):
//   A: 30 finalised days x 2        -> bedrock 60, 30 days, provisional false
//   B: days 1-28 x 1 finalised, day 29 cost 10 unfinalised, day 30 missing
//                                    -> bedrock 28, 28 days, provisional true
//   C: 30 finalised days x 0.5 (the gateway account) -> bedrock 15, slice 15
//   U: 30 days x 1, day 15 unfinalised -> bedrock 29, 29 days, provisional true
async function seedMonth() {
  await loadFixtures({
    rollups: [
      ...days("000000000001", TEAM_A, 2, DAYS),
      ...days("000000000002", TEAM_B, 1, [...DAYS.slice(0, 29)], [29], 10),
      ...days("000000000003", TEAM_C, 0.5, DAYS),
      ...days("000000000005", TEAM_U, 1, DAYS, [15]),
    ],
  });
  await storeGateway({ accountIds: [GATEWAY_ACCOUNT] });
}

// LiteLLM (member-sum fake): linked team spend a 2, b 3, c 0.5; the unlinked
// team-u member sum is 4 (SCENARIO: 3.5 + 0.5).
async function seedLiteLLM() {
  await seedScenario();
  installMemberSumFake(state, {
    ...SCENARIO_FAKE,
    teamDaily: TEAM_DAILY_SPEND,
  });
}

async function statement(
  teams = ALL,
  caller: "organisation" | "lead" = "organisation",
  readBudget?: number,
) {
  stubLiteLLMEnv();
  const mod = await import("./finance-statement");
  return {
    mod,
    rows: await mod.buildStatement({
      month: MONTH,
      teams,
      caller,
      ...(readBudget === undefined ? {} : { readBudget }),
    }),
  };
}

type Row = Awaited<ReturnType<typeof statement>>["rows"][number];
const teamRow = (rows: Row[], team: string) =>
  rows.find((r) => r.rowType === "team" && r.team === team)!;
const deptRow = (rows: Row[], dept: string) =>
  rows.find((r) => r.rowType === "department" && r.department === dept)!;
const totalRow = (rows: Row[]) => rows.find((r) => r.rowType === "total")!;
const near = (a: number | null, b: number) =>
  expect(Math.abs((a as number) - b)).toBeLessThan(1e-6);

describe("buildStatement: figures (T-L8-2, Columns)", () => {
  it("counts only finalised days in bedrock_cost_usd and reports the day counts", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    expect(teamRow(rows, "A")).toMatchObject({
      bedrockCostUsd: 60,
      bedrockDaysFinalised: 30,
      daysInMonth: 30,
    });
    // B's unfinalised day 29 (cost 10) and the missing day 30 are not counted.
    expect(teamRow(rows, "B")).toMatchObject({
      bedrockCostUsd: 28,
      bedrockDaysFinalised: 28,
      daysInMonth: 30,
    });
    expect(teamRow(rows, "C")).toMatchObject({ bedrockCostUsd: 15 });
    expect(teamRow(rows, "U")).toMatchObject({
      bedrockCostUsd: 29,
      bedrockDaysFinalised: 29,
    });
  });

  it("litellm_reported_usd is the linked team's spend, else the member sum, with its source (Columns; App Teams)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    expect(teamRow(rows, "A")).toMatchObject({
      litellmReportedUsd: 2,
      litellmSource: "team",
    });
    expect(teamRow(rows, "B")).toMatchObject({ litellmReportedUsd: 3 });
    expect(teamRow(rows, "C")).toMatchObject({ litellmReportedUsd: 0.5 });
    expect(teamRow(rows, "U")).toMatchObject({
      litellmReportedUsd: SCENARIO.total,
      litellmSource: "member-sum",
    });
  });

  it("combined_usd equals combined.ts computeTeam for the same rollups, gateway and LiteLLM figure (T-L8-2)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    // Hand values: direct Bedrock counts every rollup day (finalised or not)
    // outside the gateway slice; C's account is all slice.
    expect(teamRow(rows, "A").combinedUsd).toBe(62); // 60 + 2
    expect(teamRow(rows, "B").combinedUsd).toBe(41); // 28 + 10 + 3
    expect(teamRow(rows, "C").combinedUsd).toBe(0.5); // 0 direct + 0.5
    expect(teamRow(rows, "U").combinedUsd).toBe(34); // 29 + 1 + 4
    // Same inputs through the unchanged L6 function.
    const rollups = days(
      "000000000002",
      TEAM_B,
      1,
      DAYS.slice(0, 29),
      [29],
      10,
    );
    const expected = computeTeam({
      teamId: "team-b",
      rollups: rollups as unknown as DatedDailyRollup[],
      gateway: {
        principals: [],
        accountIds: [GATEWAY_ACCOUNT],
      },
      litellm: { kind: "rows", rows: [{ metrics: { spend: 3 } }] },
    });
    expect(teamRow(rows, "B").combinedUsd).toBe(expected.combined);
  });

  it("gateway_reconciliation_usd is the L6 reconciliation difference: C's gateway slice 15 less the LiteLLM Bedrock spend 0", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    expect(teamRow(rows, "C").gatewayReconciliationUsd).toBe(15);
    expect(teamRow(rows, "A").gatewayReconciliationUsd).toBe(0);
  });

  it("department subtotals and the total equal the sums of their rows within 1e-6 (T-L8-2)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    const eng = [teamRow(rows, "A"), teamRow(rows, "B"), teamRow(rows, "U")];
    const ops = [teamRow(rows, "C")];
    const sum = (
      list: Row[],
      key:
        | "bedrockCostUsd"
        | "litellmReportedUsd"
        | "combinedUsd"
        | "gatewayReconciliationUsd",
    ) => list.reduce((s, r) => s + (r[key] ?? 0), 0);
    for (const key of [
      "bedrockCostUsd",
      "litellmReportedUsd",
      "combinedUsd",
      "gatewayReconciliationUsd",
    ] as const) {
      near(deptRow(rows, "Engineering")[key], sum(eng, key));
      near(deptRow(rows, "Ops")[key], sum(ops, key));
      near(totalRow(rows)[key], sum([...eng, ...ops], key));
    }
    // Hand check of the headline sums.
    near(deptRow(rows, "Engineering").bedrockCostUsd, 117);
    near(totalRow(rows).bedrockCostUsd, 132);
    near(totalRow(rows).litellmReportedUsd, 9.5);
    near(totalRow(rows).combinedUsd, 137.5);
  });

  it("orders every team row, then one row per department, then one total (Rows)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    const types = rows.map((r) => r.rowType);
    expect(types.filter((t) => t === "team")).toHaveLength(4);
    expect(types.filter((t) => t === "department")).toHaveLength(2);
    expect(types.filter((t) => t === "total")).toHaveLength(1);
    expect(types.join(",")).toBe(
      "team,team,team,team,department,department,total",
    );
    expect(rows.every((r) => r.month === MONTH && r.daysInMonth === 30)).toBe(
      true,
    );
    expect(deptRow(rows, "Engineering").team).toBe("");
    expect(totalRow(rows)).toMatchObject({ department: "", team: "" });
  });
});

describe("buildStatement: provisional (T-L8-4)", () => {
  it("is true with an unfinalised day (U), a missing day (B) and false for a fully finalised month (A, C)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement();
    expect(teamRow(rows, "A").provisional).toBe(false);
    expect(teamRow(rows, "C").provisional).toBe(false);
    expect(teamRow(rows, "B").provisional).toBe(true);
    expect(teamRow(rows, "U").provisional).toBe(true);
    expect(deptRow(rows, "Engineering").provisional).toBe(true);
    expect(deptRow(rows, "Ops").provisional).toBe(false);
    expect(totalRow(rows).provisional).toBe(true);
  });
});

describe("buildStatement: LiteLLM or the gateway missing (T-L8-7, Columns, LiteLLM reads)", () => {
  it("LiteLLM unavailable: the rows are produced, LiteLLM, combined and reconciliation cells are empty, note says why", async () => {
    await seedMonth();
    installFake(state, { outage: true });
    const { rows } = await statement(); // must not throw
    const a = teamRow(rows, "A");
    expect(a.bedrockCostUsd).toBe(60);
    expect(a.litellmReportedUsd).toBeNull();
    expect(a.combinedUsd).toBeNull();
    expect(a.gatewayReconciliationUsd).toBeNull();
    expect(a.note).toMatch(/LiteLLM unavailable/i);
    expect(teamRow(rows, "U").litellmReportedUsd).toBeNull();
  });

  it("the gateway not configured: combined and reconciliation cells are empty, the LiteLLM figure stays, note gives the reason", async () => {
    await seedMonth();
    await seedLiteLLM();
    await testDoc().send(
      new DeleteCommand({
        TableName: TEST_TABLE_NAME,
        Key: { PK: "LITELLM#CONFIG", SK: "GATEWAY" },
      }),
    );
    const { rows } = await statement();
    const a = teamRow(rows, "A");
    expect(a.litellmReportedUsd).toBe(2);
    expect(a.bedrockCostUsd).toBe(60);
    expect(a.combinedUsd).toBeNull();
    expect(a.gatewayReconciliationUsd).toBeNull();
    expect(a.note).toMatch(/gateway/i);
  });

  it("a member sum that throws leaves that team's LiteLLM cells empty with a note and never fails the statement", async () => {
    await seedMonth();
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      teamDaily: TEAM_DAILY_SPEND,
      failUsers: [SCENARIO.luserU1],
    });
    const { rows } = await statement();
    const u = teamRow(rows, "U");
    expect(u.litellmReportedUsd).toBeNull();
    expect(u.combinedUsd).toBeNull();
    expect(u.note).not.toBe("");
    // The other teams are untouched.
    expect(teamRow(rows, "A").litellmReportedUsd).toBe(2);
  });
});

describe("buildStatement: a lead's statement (LT45, Q-R6-3)", () => {
  it("holds only the lead's team rows with the LiteLLM figure and no Bedrock, combined, reconciliation, subtotal or total", async () => {
    await seedMonth();
    await seedLiteLLM();
    const { rows } = await statement([TEAM_A], "lead");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowType: "team",
      team: "A",
      litellmReportedUsd: 2,
      litellmSource: "team",
      bedrockCostUsd: null,
      bedrockDaysFinalised: null,
      provisional: null,
      combinedUsd: null,
      gatewayReconciliationUsd: null,
    });
  });

  it("two callers with different scopes after one cached read get different rows (T14, Rule 60.10)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const first = await statement([TEAM_A], "lead");
    const second = await statement([TEAM_C], "lead");
    expect(first.rows.map((r) => r.team)).toEqual(["A"]);
    expect(second.rows.map((r) => r.team)).toEqual(["C"]);
    // And an organisation caller afterwards is not served the lead's shape.
    const org = await statement();
    expect(teamRow(org.rows, "A").bedrockCostUsd).toBe(60);
  });
});

describe("statementCsv (Columns, CSV safety; T-L8-2, T-L8-5)", () => {
  it("writes the 13 spec columns, money with six decimals, a dot and no symbol, and an absent figure as an empty cell", async () => {
    await seedMonth();
    installFake(state, { outage: true });
    const { mod, rows } = await statement([TEAM_A]);
    expect(mod.STATEMENT_HEADERS).toEqual([
      "month",
      "department",
      "team",
      "row_type",
      "bedrock_cost_usd",
      "bedrock_days_finalised",
      "days_in_month",
      "provisional",
      "litellm_reported_usd",
      "litellm_source",
      "combined_usd",
      "gateway_reconciliation_usd",
      "note",
    ]);
    const [record] = csvRecords(mod.statementCsv(rows));
    expect(record).toMatchObject({
      month: MONTH,
      team: "A",
      row_type: "team",
      bedrock_cost_usd: "60.000000",
      bedrock_days_finalised: "30",
      days_in_month: "30",
      provisional: "false",
      litellm_reported_usd: "",
      combined_usd: "",
      gateway_reconciliation_usd: "",
    });
    expect(record!.bedrock_cost_usd).toMatch(/^-?\d+\.\d{6}$/);
  });

  it("a team and department name with a comma, a quote, a newline and a leading = round-trips as one safe cell each (LT46, T-L8-5)", async () => {
    await seedMonth();
    await seedLiteLLM();
    const nasty = {
      teamId: "team-a",
      teamName: '=Evil, "team"\nline2',
      departmentId: "dept-eng",
      departmentName: '=Dept, "x"\nline2',
    };
    const { mod, rows } = await statement([nasty]);
    const parsed = parseCsv(mod.statementCsv(rows));
    expect(parsed.every((r) => r.length === mod.STATEMENT_HEADERS.length)).toBe(
      true,
    );
    const teamLine = csvRecords(mod.statementCsv(rows)).find(
      (r) => r.row_type === "team",
    )!;
    expect(teamLine.team).toBe(`'${nasty.teamName}`);
    expect(teamLine.department).toBe(`'${nasty.departmentName}`);
  });
});

// ---- L8 review round 1 (docs/specs/2026-11-10-litellm.md, "Agent decisions
// (2026-12-02, L8 review round 1; coordinator rulings)") -----------------------
//
// Seam assumed (the developer adds it): buildStatement takes an optional
// `readBudget?: number`, the request-wide cap on LiteLLM calls (default 200, as
// the organisation route's MEMBER_READ_BUDGET). Each linked-team read counts 1
// against it before the unlinked teams are sized.
//
// Arithmetic of the fixtures (USER_DAILY_PAGE_CAP 10 => a member reserves 11):
// the linked teams A, B, C take 3 of the cap; V has one member with a stored
// link (worst case 1 call); U has three (worst case 1 + 2 + 2 = 5). At cap 15
// the unlinked teams have 12 left: V first fits (uses 1, leaves 11) and U
// cannot reserve a second member, so U is over budget; U first would use 3 and
// leave V only 9 (< 11), so input order would change the file. At cap 13 only
// 10 is left, so V is over budget too.

async function seedBudgetWorld() {
  await seedMonth();
  await seedScenario();
  await seedLinkedMembers("team-v", 1);
  installMemberSumFake(state, {
    ...SCENARIO_FAKE,
    teamDaily: TEAM_DAILY_SPEND,
    daily: {
      ...SCENARIO_FAKE.daily,
      "lu-team-v-1": [{ date: "2026-11-02", spend: 1.25 }],
    },
  });
}

describe("buildStatement: a deterministic read budget (Monthly statement (L8) Read budget; LD34, AT6)", () => {
  it("sizes the teams smallest first: with U (3 members) listed before V (1), V keeps its figure and U is over budget", async () => {
    await seedBudgetWorld();
    const { rows } = await statement([...ALL, TEAM_V], "organisation", 15);
    expect(teamRow(rows, "V")).toMatchObject({
      litellmReportedUsd: 1.25,
      litellmSource: "member-sum",
    });
    const u = teamRow(rows, "U");
    expect(u).toMatchObject({
      litellmReportedUsd: null,
      litellmSource: "none",
      combinedUsd: null,
      gatewayReconciliationUsd: null,
    });
    expect(u.note).toMatch(/Read budget exceeded/);
    expect(u.note).not.toMatch(/LiteLLM unavailable/i);
  });

  it("counts the linked-team reads against the cap: at cap 13 only 10 is left and V is over budget too", async () => {
    await seedBudgetWorld();
    const { rows } = await statement([...ALL, TEAM_V], "organisation", 13);
    expect(teamRow(rows, "V").litellmReportedUsd).toBeNull();
    expect(teamRow(rows, "V").note).toMatch(/Read budget exceeded/);
    // The linked teams' own reads are fixed and never skipped.
    expect(teamRow(rows, "A").litellmReportedUsd).toBe(2);
  });

  it("two builds of the same month are byte-identical, whatever the input order of the teams", async () => {
    await seedBudgetWorld();
    const teams = [...ALL, TEAM_V];
    const first = await statement(teams, "organisation", 15);
    const second = await statement(teams, "organisation", 15);
    const csv = first.mod.statementCsv(first.rows);
    expect(second.mod.statementCsv(second.rows)).toBe(csv);
    const reversed = await statement([...teams].reverse(), "organisation", 15);
    for (const name of ["A", "B", "C", "U", "V"]) {
      expect(teamRow(reversed.rows, name)).toEqual(teamRow(first.rows, name));
    }
  });
});

describe("buildStatement: errors (Monthly statement (L8) Errors; Rule 60.17)", () => {
  it("a LiteLLM error on a member read gives empty cells and the note LiteLLM unavailable, never the budget note", async () => {
    await seedMonth();
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      teamDaily: TEAM_DAILY_SPEND,
      failUsers: [SCENARIO.luserU1],
    });
    const u = teamRow((await statement()).rows, "U");
    expect(u.litellmReportedUsd).toBeNull();
    expect(u.note).toMatch(/LiteLLM unavailable/i);
    expect(u.note).not.toMatch(/Read budget exceeded/);
  });

  it("a DynamoDB error thrown by a read fails the build instead of becoming an empty cell", async () => {
    await seedMonth();
    await seedLiteLLM();
    failure.members = true;
    await expect(statement()).rejects.toThrow(/DynamoDB throttling/);
  });
});

describe("buildStatement: coverage on aggregates (Monthly statement (L8) Coverage; App Teams section 4)", () => {
  it("a member sum that matched only some members carries 'n of m members matched'; a full match carries none", async () => {
    await seedMonth();
    await seedLinkedMembers("team-v", 1);
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      teamDaily: TEAM_DAILY_SPEND,
      daily: {
        ...SCENARIO_FAKE.daily,
        "lu-team-v-1": [{ date: "2026-11-02", spend: 1.25 }],
      },
    });
    const { rows } = await statement([TEAM_U, TEAM_V]);
    expect(teamRow(rows, "U").litellmReportedUsd).toBe(SCENARIO.total);
    expect(teamRow(rows, "U").note).toMatch(/2 of 3 members matched/);
    expect(teamRow(rows, "V").note).not.toMatch(/members matched/);
  });

  it("a department and the total that include teams without a figure carry 'n teams without a figure' (LiteLLM down: 3 in Engineering, 1 in Ops, 4 in all)", async () => {
    await seedMonth();
    installFake(state, { outage: true });
    const { rows } = await statement();
    expect(deptRow(rows, "Engineering").note).toMatch(
      /3 teams without a figure/,
    );
    expect(deptRow(rows, "Ops").note).toMatch(/\b1 teams? without a figure/);
    expect(totalRow(rows).note).toMatch(/4 teams without a figure/);
  });

  it("a department whose teams all have a figure carries no such note (budget world: Ops clean, Engineering lacks U only)", async () => {
    await seedBudgetWorld();
    const { rows } = await statement([...ALL, TEAM_V], "organisation", 15);
    expect(deptRow(rows, "Ops").note).not.toMatch(/without a figure/);
    expect(deptRow(rows, "Engineering").note).toMatch(
      /\b1 teams? without a figure/,
    );
    expect(totalRow(rows).note).toMatch(/\b1 teams? without a figure/);
  });
});

describe("statementCsv: a negative reconciliation is a number (Monthly statement (L8) Money; Columns; LT46)", () => {
  it("writes -25.000000 with no apostrophe in the team row and carries it into the department and total rows", async () => {
    await seedMonth();
    // C's gateway slice is 15; LiteLLM reports 40 of Bedrock spend for it.
    state.fake = createFakeLiteLLM(
      combinedHandler({
        teamDaily: {
          [LTEAM["team-c"]]: [dailyRow(40, { bedrock: 40 }, `${MONTH}-02`)],
          [LTEAM["team-a"]]: [dailyRow(2, {}, `${MONTH}-02`)],
        },
      }),
    );
    vi.stubGlobal("fetch", state.fake.fetch);
    const { mod, rows } = await statement([TEAM_A, TEAM_C]);
    const csv = mod.statementCsv(rows);
    expect(csv).not.toContain("'-");
    const records = csvRecords(csv);
    const team = records.find((r) => r.team === "C");
    expect(team).toBeDefined();
    expect(team?.gateway_reconciliation_usd).toBe("-25.000000");
    expect(
      records.find((r) => r.row_type === "department" && r.department === "Ops")
        ?.gateway_reconciliation_usd,
    ).toBe("-25.000000");
    expect(
      records.find((r) => r.row_type === "total")?.gateway_reconciliation_usd,
    ).toBe("-25.000000");
  });
});
