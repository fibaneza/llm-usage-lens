import { join } from "node:path";

import { ApiErrorBodySchema } from "@llm-usage-lens/shared";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { dailyRow } from "@/test/fakes/fake-litellm-combined";
import {
  LTEAM,
  signInWithRoles,
  stubLiteLLMEnv,
} from "@/test/fakes/fake-litellm-views";
import { resetFakeCache } from "@/test/fakes/next-cache-fake";
import { installFakeOtel, recordedSpans } from "@/test/fakes/otel-fake";
import { buildRollup } from "@/test/fixtures/rollup-builder";
import { CALLERS, accounts, signInAs } from "@/test/fixtures/scope-fixtures";
import type { CallerName } from "@/test/fixtures/scope-fixtures";
import { csvRecords, parseCsv } from "@/test/support/csv-test-support";
import { auditToday } from "@/test/support/governance-route-support";
import {
  GW_ACCOUNT_B,
  setupCombinedSuite,
  storeGateway,
} from "@/test/support/litellm-combined-support";
import { loadFixtures } from "@/test/support/test-support";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)": Route
// (GET /api/finance/statement?month=YYYY-MM; text/csv, attachment, private,
// no-store; month is a UTC calendar month, not future, not older than 12
// months, else 400), Who (internal-admin, internal-auditor, internal-org-admin
// whole; a lead its teams with the LiteLLM columns only; everyone else 403;
// rows filtered after the cached reads, Rule 60.10), Rows, Columns, Audit
// (finance.statement.download; a refusal writes one denied record), threats
// LT45 and LT47; tests T-L8-1, T-L8-3, T-L8-6 (T-L8-2, 4, 5, 7 are other files).
// Q-R6-3 (user, 2026-12-01): a lead's statement holds only the
// LiteLLM-reported figures of its teams. Rules 10.3, 60.10, 60.22, 60.24a.
//
// Contract for the developer (app/api/finance/statement/route.ts, GET):
//   - 401 without a session; 403 FORBIDDEN for a caller that is neither
//     internal-admin / internal-auditor / internal-org-admin nor a lead
//     (team or department admin scope), BEFORE the month is parsed and before
//     any read; both refusals write one `denied` audit record
//     (action finance.statement.download, code FORBIDDEN, route
//     { method: "GET", pattern: "/api/finance/statement" }).
//   - A bad month after the role check is 400 BAD_REQUEST (`{ error }` JSON)
//     with one `denied` record (code BAD_REQUEST); no LiteLLM call.
//   - 200: Content-Type text/csv, Content-Disposition `attachment;
//     filename="...<month>....csv"`, Cache-Control private, no-store.
//   - Row order: every team row, then every department row, then one total.
//   - A lead: team rows only; bedrock_cost_usd, bedrock_days_finalised,
//     combined_usd and gateway_reconciliation_usd are empty cells.
//   - Audit success record: action finance.statement.download, result
//     success, actor = caller oid, target.id = month, and snapshot
//     after = { month, scope, rowCount }, where scope is the string
//     "organisation" or the array of team ids, rowCount = data rows of the
//     CSV. (The snapshot allowlist in packages/shared gains month, scope and
//     rowCount; the action list gains finance.statement.download.)
//   - Month under test: 2026-10 (clock frozen at 2026-11-14 by the suite).
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
// The real in-memory cache fake: T14 needs a read cached for one caller to be
// served to the next.
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});

// L8 review round 1 fault switches: a failing audit store for the success
// record only (LT47), and a DynamoDB error thrown by a team-membership read
// (Errors). Everything else is the real code on DynamoDB Local (Rule 60.22).
const faults = vi.hoisted(() => ({ audit: false, members: false }));
vi.mock("@/lib/data/finance-statement", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/data/finance-statement")>();
  return {
    ...actual,
    recordStatementDownload: (
      ...args: Parameters<typeof actual.recordStatementDownload>
    ) =>
      faults.audit
        ? Promise.reject(new Error("simulated audit store failure"))
        : actual.recordStatementDownload(...args),
  };
});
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
      faults.members
        ? Promise.reject(
            Object.assign(new Error("simulated DynamoDB throttling"), {
              name: "ProvisionedThroughputExceededException",
            }),
          )
        : actual.listAllTeamMemberOids(...args),
  };
});

const ACTION = "finance.statement.download";
const PATTERN = "/api/finance/statement";
const MONTH = "2026-10";
const HEADER = [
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
];
const BEDROCK_CELLS = [
  "bedrock_cost_usd",
  "bedrock_days_finalised",
  "combined_usd",
  "gateway_reconciliation_usd",
] as const;
const ORG_CALLERS = ["admin", "orgAdmin", "auditor"] as const;
const ALL_TEAMS = ["team-a", "team-b", "team-c", "team-m", "team-u"];
const ROUTE_FILE = join(__dirname, "route.ts");

type Who = CallerName | "noRole";
const as = async (who: Who) => {
  if (who === "noRole") await signInWithRoles([]);
  else signInAs(who);
};

// World (scope-fixtures + views + combined extras): teams A, B (dept-eng),
// C, M (dept-ops), U (dept-eng, unlinked); finalised rollups 2026-10-01..03,
// team-a also has an UNFINALISED day (2026-10-04, cost 100).
const state = setupCombinedSuite(() => ({
  teamDaily: {
    [LTEAM["team-a"]]: [dailyRow(10, { bedrock: 10 })],
    [LTEAM["team-b"]]: [dailyRow(20, { bedrock: 20 })],
    "*": [],
  },
}));

beforeAll(() => installFakeOtel());
afterEach(() => {
  faults.audit = false;
  faults.members = false;
});

beforeEach(async () => {
  resetFakeCache();
  authMock.mockReset();
  authMock.mockResolvedValue(null);
  const acct = accounts[0];
  if (!acct) throw new Error("fixture account missing");
  await loadFixtures({
    rollups: [
      {
        ...buildRollup({
          date: "2026-10-04",
          accountId: acct.accountId,
          teamId: "team-a",
          teamName: "A",
          departmentId: "dept-eng",
          departmentName: "Engineering",
          models: { "claude-sonnet": { cost: 100 } },
        }),
        costFinalized: false,
      },
    ],
  });
  await storeGateway({ accountIds: [GW_ACCOUNT_B] });
});

type Handler = (
  request: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;

// Loads the route once per test (stubLiteLLMEnv resets modules, so it runs
// once, not per call: T14 needs one module instance and one cache).
async function route(): Promise<(query?: string) => Promise<Response>> {
  stubLiteLLMEnv();
  const mod = (await import(/* @vite-ignore */ ROUTE_FILE)) as {
    GET: Handler;
  };
  return (query = `month=${MONTH}`) =>
    mod.GET(
      new Request(`http://localhost:3000${PATTERN}?${query}`, {
        headers: { host: "localhost:3000" },
      }),
      { params: Promise.resolve({}) },
    );
}

type Rec = Record<string, string>;
const TEAM_IDS: Record<string, string> = {
  A: "team-a",
  B: "team-b",
  C: "team-c",
  M: "team-m",
  U: "team-u",
};
const DEPT_IDS: Record<string, string> = {
  Engineering: "dept-eng",
  Ops: "dept-ops",
};
// The team and department cells may hold the id or the name; both resolve.
const teamOf = (r: Rec) => TEAM_IDS[r.team ?? ""] ?? r.team ?? "";
const deptOf = (r: Rec) => DEPT_IDS[r.department ?? ""] ?? r.department ?? "";
const ofType = (rows: Rec[], type: string) =>
  rows.filter((r) => r.row_type === type);

async function statement(who: Who, query?: string) {
  await as(who);
  const get = await route();
  const res = await get(query);
  const text = await res.text();
  return { res, text, rows: res.status === 200 ? csvRecords(text) : [] };
}

const auditOf = async (action = ACTION) =>
  (await auditToday()).filter((r) => r.action === action);
const deniedOf = async () =>
  (await auditOf()).filter((r) => r.result === "denied");
const downloadsOf = async () =>
  (await auditOf()).filter((r) => r.result === "success");

// ---------------------------------------------------------------- T-L8-1

describe("GET /api/finance/statement: session, role, month, headers (T-L8-1)", () => {
  it("401 UNAUTHORIZED without a session, no-store, no audit record (Rule 10.3, 50.4)", async () => {
    const get = await route();
    const res = await get();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(ApiErrorBodySchema.parse(await res.json()).error.code).toBe(
      "UNAUTHORIZED",
    );
    expect(await auditOf()).toEqual([]);
    expect(state.fake.calls).toEqual([]);
  });

  it.each<[Who]>([["viewerNone"], ["memberA"], ["noRole"]])(
    "%s -> 403 FORBIDDEN as JSON, before the month is parsed and before any LiteLLM call (Who; Rule 10.3)",
    async (who) => {
      // A bad month proves the role check runs first (403, not 400).
      const { res, text } = await statement(who, "month=not-a-month");
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = ApiErrorBodySchema.parse(JSON.parse(text));
      expect(body.error.code).toBe("FORBIDDEN");
      expect(state.fake.calls).toEqual([]);
    },
  );

  it.each<[string]>([
    ["not-a-month"],
    ["2026-13"],
    ["2026-00"],
    ["2026-1"],
    ["202610"],
    ["2026-10-01"],
    [""],
    ["2026-12"], // the month after the frozen "today" (2026-11-14): the future
    ["2027-01"],
    ["2025-10"], // 13 months back: older than the 12-month retention
    ["2024-01"],
  ])(
    "an admin asking for month=%j gets 400 BAD_REQUEST with no LiteLLM call (Route)",
    async (month) => {
      const { res, text } = await statement("admin", `month=${month}`);
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(ApiErrorBodySchema.parse(JSON.parse(text)).error.code).toBe(
        "BAD_REQUEST",
      );
      expect(state.fake.calls).toEqual([]);
    },
  );

  it("a missing month is 400 BAD_REQUEST (Route)", async () => {
    const { res, text } = await statement("admin", "");
    expect(res.status).toBe(400);
    expect(ApiErrorBodySchema.parse(JSON.parse(text)).error.code).toBe(
      "BAD_REQUEST",
    );
  });

  it("the current UTC month is allowed (not in the future) (Route)", async () => {
    const { res } = await statement("admin", "month=2026-11");
    expect(res.status).toBe(200);
  });

  it("200 is text/csv, an attachment named for the month, private no-store, with the exact header row (Route, Columns)", async () => {
    const { res, text } = await statement("admin");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-type")).toMatch(/^text\/csv/);
    const disposition = res.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment/);
    expect(disposition).toMatch(/filename="?[^"]*2026-10[^"]*\.csv"?/);
    expect(parseCsv(text)[0]).toEqual(HEADER);
    expect(text).toContain("\r\n");
  });
});

// ---------------------------------------------------------------- T-L8-3

describe("GET /api/finance/statement: scope, organisation callers (T-L8-3, LT45)", () => {
  it.each(ORG_CALLERS.map((c) => [c] as const))(
    "%s gets every team, one subtotal per department and one total, teams first (Who, Rows)",
    async (who) => {
      const { res, rows } = await statement(who);
      expect(res.status).toBe(200);
      const teams = ofType(rows, "team");
      expect(teams.map(teamOf).sort()).toEqual(ALL_TEAMS);
      const depts = ofType(rows, "department");
      expect(depts.map(deptOf).sort()).toEqual(["dept-eng", "dept-ops"]);
      expect(ofType(rows, "total")).toHaveLength(1);
      expect(rows).toHaveLength(ALL_TEAMS.length + 2 + 1);
      // Rows: one row per team, then the subtotals, then the total.
      const order = rows.map((r) => r.row_type);
      expect(order).toEqual([
        ...teams.map(() => "team"),
        ...depts.map(() => "department"),
        "total",
      ]);
      expect(rows.every((r) => r.month === MONTH)).toBe(true);
    },
  );

  it("an organisation caller's team rows carry the Bedrock and LiteLLM figures: finalised days only, six decimals (Columns)", async () => {
    const { rows } = await statement("auditor");
    const a = ofType(rows, "team").find((r) => teamOf(r) === "team-a");
    expect(a).toMatchObject({
      bedrock_cost_usd: "33.000000", // 3 finalised days x 11; the 100 day is excluded
      bedrock_days_finalised: "3",
      days_in_month: "31",
      provisional: "true",
      litellm_reported_usd: "10.000000",
      litellm_source: "team",
    });
    expect(a?.combined_usd).not.toBe("");
    const c = ofType(rows, "team").find((r) => teamOf(r) === "team-c");
    expect(c?.bedrock_cost_usd).toBe("123.000000");
  });
});

describe("GET /api/finance/statement: scope, leads (T-L8-3, LT45, Q-R6-3)", () => {
  it("a team admin gets only its team's row: no subtotal, no total (Who, Rows)", async () => {
    const { res, rows } = await statement("teamAdminA");
    expect(res.status).toBe(200);
    expect(rows.map((r) => r.row_type)).toEqual(["team"]);
    expect(rows.map(teamOf)).toEqual(["team-a"]);
  });

  it("a department admin gets the teams of its department only, no subtotal, no total (Who, Rows)", async () => {
    const { res, rows } = await statement("deptAdminEng");
    expect(res.status).toBe(200);
    expect(ofType(rows, "department")).toEqual([]);
    expect(ofType(rows, "total")).toEqual([]);
    expect(rows.map(teamOf).sort()).toEqual(["team-a", "team-b", "team-u"]);
  });

  it.each([["teamAdminA"], ["deptAdminEng"]] as const)(
    "%s: the Bedrock, days-finalised, combined and reconciliation cells are empty on every row; the LiteLLM cells are filled (Who, LT45)",
    async (who) => {
      const { rows } = await statement(who);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        for (const column of BEDROCK_CELLS) {
          expect(row[column], `${teamOf(row)} ${column}`).toBe("");
        }
      }
      const a = rows.find((r) => teamOf(r) === "team-a");
      expect(a).toMatchObject({
        litellm_reported_usd: "10.000000",
        litellm_source: "team",
      });
    },
  );

  it.each([["teamAdminA"], ["deptAdminEng"]] as const)(
    "%s: no Bedrock or combined figure of any team appears anywhere in the file (LT45, Q-R6-3)",
    async (who) => {
      const { text } = await statement(who);
      // 33 / 69 / 123 / 15 / 3: the teams' Bedrock sums; 133 and 143: the
      // provisional sum and its combined with team-a's LiteLLM 10; 43: combined
      // over finalised days; 102 / 138 / 240 / 243: subtotals and totals.
      for (const figure of [
        "33.000000",
        "133.000000",
        "143.000000",
        "43.000000",
        "69.000000",
        "123.000000",
        "15.000000",
        "102.000000",
        "105.000000",
        "138.000000",
        "240.000000",
        "243.000000",
      ]) {
        expect(text, figure).not.toContain(figure);
      }
    },
  );

  it("a lead cannot widen its scope with query parameters (LT45)", async () => {
    const { rows } = await statement(
      "teamAdminA",
      `month=${MONTH}&scope=organisation&teamId=team-b&departmentId=dept-ops&teams=team-c`,
    );
    expect(rows.map(teamOf)).toEqual(["team-a"]);
    expect(ofType(rows, "total")).toEqual([]);
  });

  it("a gateway-account team's row for a lead keeps its Bedrock cells empty and shows the LiteLLM figure (LT45)", async () => {
    const { res, rows } = await statement("deptAdminEng");
    expect(res.status).toBe(200);
    const b = rows.find((r) => teamOf(r) === "team-b"); // account 000000000002 is the gateway's
    expect(b).toBeDefined();
    for (const column of BEDROCK_CELLS) expect(b?.[column]).toBe("");
    expect(b?.litellm_reported_usd).toBe("20.000000");
  });
});

describe("GET /api/finance/statement: filtering happens after the cached reads (T-L8-3, T14, Rule 60.10)", () => {
  it("callers with different scopes sharing one cached read get different rows, in any order", async () => {
    const get = await route();
    const teamsFor = async (who: Who) => {
      await as(who);
      const res = await get();
      expect(res.status).toBe(200);
      return csvRecords(await res.text())
        .filter((r) => r.row_type === "team")
        .map(teamOf)
        .sort();
    };
    expect(await teamsFor("admin")).toEqual(ALL_TEAMS);
    expect(await teamsFor("teamAdminA")).toEqual(["team-a"]);
    expect(await teamsFor("deptAdminEng")).toEqual([
      "team-a",
      "team-b",
      "team-u",
    ]);
    expect(await teamsFor("auditor")).toEqual(ALL_TEAMS);
    expect(await teamsFor("teamAdminA")).toEqual(["team-a"]);
  });

  it("a lead's download warmed the cache first never leaks to the organisation caller or back (T14)", async () => {
    const get = await route();
    await as("teamAdminA");
    const lead = await (await get()).text();
    await as("orgAdmin");
    const org = csvRecords(await (await get()).text());
    expect(ofType(org, "team")).toHaveLength(ALL_TEAMS.length);
    expect(
      ofType(org, "team").find((r) => teamOf(r) === "team-a")?.bedrock_cost_usd,
    ).toBe("33.000000");
    await as("teamAdminA");
    expect(await (await get()).text()).toBe(lead);
  });
});

// ---------------------------------------------------------------- T-L8-6

describe("GET /api/finance/statement: audit (T-L8-6, LT47)", () => {
  it.each(ORG_CALLERS.map((c) => [c] as const))(
    "%s: one finance.statement.download record with actor, month, scope organisation and the row count",
    async (who) => {
      const { res, rows } = await statement(who);
      expect(res.status).toBe(200);
      const records = await downloadsOf();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        actor: CALLERS[who].oid,
        action: ACTION,
        result: "success",
        target: { id: MONTH },
        after: { month: MONTH, scope: "organisation", rowCount: rows.length },
      });
      expect(rows).toHaveLength(8);
      expect(await deniedOf()).toEqual([]);
    },
  );

  it("a team admin's record names its team ids as the scope and counts its rows", async () => {
    const { rows } = await statement("teamAdminA");
    const records = await downloadsOf();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      actor: CALLERS.teamAdminA.oid,
      result: "success",
      after: { month: MONTH, scope: ["team-a"], rowCount: rows.length },
    });
    expect(rows).toHaveLength(1);
  });

  it("a department admin's record names the team ids of its department", async () => {
    const { rows } = await statement("deptAdminEng");
    const [record] = await downloadsOf();
    const scope = (record?.after as { scope?: unknown } | undefined)?.scope;
    expect(Array.isArray(scope) ? [...scope].sort() : scope).toEqual([
      "team-a",
      "team-b",
      "team-u",
    ]);
    expect(record?.after).toMatchObject({ rowCount: rows.length });
  });

  it("the record holds no figure and no file text", async () => {
    const { text } = await statement("admin");
    const json = JSON.stringify(await downloadsOf());
    for (const figure of ["33.000000", "10.000000", "243.000000"]) {
      expect(json).not.toContain(figure);
    }
    expect(json).not.toContain(text.split("\r\n")[1] ?? "unreachable");
  });

  it.each<[Who]>([["viewerNone"], ["memberA"], ["noRole"]])(
    "%s refused with 403: exactly one denied record, no success record (Audit)",
    async (who) => {
      const { res } = await statement(who);
      expect(res.status).toBe(403);
      const denied = await deniedOf();
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        action: ACTION,
        result: "denied",
        category: "security",
        code: "FORBIDDEN",
        route: { method: "GET", pattern: PATTERN },
      });
      if (who !== "noRole") {
        expect(denied[0]?.actor).toBe(CALLERS[who].oid);
      }
      expect(await downloadsOf()).toEqual([]);
    },
  );

  it.each<[Who, string]>([
    ["admin", "not-a-month"],
    ["admin", "2026-12"],
    ["admin", "2025-10"],
    ["orgAdmin", "2026-13"],
    ["teamAdminA", "2027-01"],
    ["deptAdminEng", "2024-01"],
  ])(
    "%s asking for month=%s: 400 and exactly one denied record with BAD_REQUEST, no success record (Audit)",
    async (who, month) => {
      const { res } = await statement(who, `month=${month}`);
      expect(res.status).toBe(400);
      const denied = await deniedOf();
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        actor: CALLERS[who as CallerName].oid,
        action: ACTION,
        result: "denied",
        code: "BAD_REQUEST",
        route: { method: "GET", pattern: PATTERN },
      });
      expect(await downloadsOf()).toEqual([]);
    },
  );

  it("a refusal's record carries neither the raw month nor any query text (Audit, T22 spirit)", async () => {
    await statement("admin", "month=PROBE-RAW-MONTH-77");
    const json = JSON.stringify(await deniedOf());
    expect(json).not.toContain("PROBE-RAW-MONTH-77");
  });

  it("an unauthenticated request writes no record at all", async () => {
    const get = await route();
    await get();
    expect(await auditOf()).toEqual([]);
  });
});

// ------------------------------------------------- L8 review round 1

describe("GET /api/finance/statement: failures fail the download (LT47; LiteLLM spec - Monthly statement (L8), Errors; Rule 60.17)", () => {
  it("a failed audit write fails the download: an error answer, no CSV body, no success record (LT47)", async () => {
    faults.audit = true;
    const { res, text } = await statement("admin");
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.headers.get("content-type")).not.toMatch(/^text\/csv/);
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(text).not.toContain(HEADER.join(","));
    expect(text).not.toContain("33.000000");
    expect(await downloadsOf()).toEqual([]);
  });

  it("a DynamoDB error thrown by a read answers 500 INTERNAL with no CSV body, records the exception on the request span, and writes no success record", async () => {
    faults.members = true; // team-u is unlinked, so its membership is read
    recordedSpans.length = 0;
    const { res, text } = await statement("admin");
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(ApiErrorBodySchema.parse(JSON.parse(text)).error.code).toBe(
      "INTERNAL",
    );
    expect(text).not.toContain(HEADER.join(","));
    expect(text).not.toContain("DynamoDB"); // no internals in the body
    const span = recordedSpans.find((s) => s.name === "api.route");
    expect(span?.exceptions.length).toBeGreaterThanOrEqual(1);
    expect(await downloadsOf()).toEqual([]);
  });
});
