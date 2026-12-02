import {
  DepartmentDetailResponseSchema,
  DepartmentsResponseSchema,
  OverviewResponseSchema,
  RankingResponseSchema,
  ServicesResponseSchema,
  TeamDetailResponseSchema,
  TeamsResponseSchema,
  UsersResponseSchema,
  apiSuccessSchema,
  ApiErrorBodySchema,
} from "@llm-usage-lens/shared";
import type { z } from "zod";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "@/auth";
import { buildRollup, toStoredRollup } from "@/test/fixtures/rollup-builder";
import {
  clearTable,
  putRaw,
  ensureTestTable,
  loadFixtures,
  makeAccount,
} from "@/test/support/test-support";

import { GET as getDepartmentDetail } from "../departments/[id]/route";
import { GET as getDepartments } from "../departments/route";
import { GET as getOverview } from "../overview/route";
import { GET as getRanking } from "../ranking/route";
import { GET as getServices } from "../services/route";
import { GET as getTeamDetail } from "../teams/[id]/route";
import { GET as getTeams } from "../teams/route";
import { GET as getUsers } from "../users/route";

// Source: docs/specs/2026-05-15-implementation-phases.md — Phase 3.3 Verify;
// docs/specs/2026-05-15-data-model.md — "API Routes", "In-Memory Aggregation";
// Rules 10.3, 20.8, 20.11, 50.4, 60.23. Only the session (`@/auth`) is mocked.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const RANGE = "dateFrom=2026-10-01&dateTo=2026-10-02";
const eng = makeAccount(1);
const fin = makeAccount(3, {
  departmentId: "dept-finance",
  departmentName: "Finance",
  teamId: "team-ledger",
  teamName: "Ledger",
});

type Handler = (
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) => Promise<Response>;

const call = (handler: unknown, url: string, id = "x") =>
  (handler as Handler)(new Request(`http://localhost${url}`), {
    params: Promise.resolve({ id }),
  });

function signedIn(on: boolean) {
  (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
    on
      ? {
          user: {
            oid: "oid-test",
            name: "Test",
            email: "t@company.com",
            roles: ["internal-admin"],
          },
        }
      : null,
  );
}

beforeAll(ensureTestTable);
beforeEach(async () => {
  signedIn(true);
  await clearTable();
  await loadFixtures({
    accounts: [eng, fin],
    rollups: [
      buildRollup({
        date: "2026-10-01",
        accountId: eng.accountId,
        models: {
          "claude-sonnet": {
            cost: 10,
            byUser: { "a@x.com": 10 },
            byService: { "payments-api": 10 },
          },
        },
        nonModel: { guardrails: { cost: 1, recurring: false } },
      }),
      buildRollup({
        date: "2026-10-02",
        accountId: fin.accountId,
        departmentId: "dept-finance",
        departmentName: "Finance",
        teamId: "team-ledger",
        teamName: "Ledger",
        models: {},
        nonModel: { "provisioned-throughput": { cost: 20, recurring: true } },
      }),
    ],
  });
});

const routes: {
  name: string;
  handler: unknown;
  path: string;
  schema: z.ZodType;
  id?: string;
}[] = [
  {
    name: "overview",
    handler: getOverview,
    path: "/api/overview",
    schema: OverviewResponseSchema,
  },
  {
    name: "ranking",
    handler: getRanking,
    path: "/api/ranking",
    schema: RankingResponseSchema,
  },
  {
    name: "departments",
    handler: getDepartments,
    path: "/api/departments",
    schema: DepartmentsResponseSchema,
  },
  {
    name: "departments/[id]",
    handler: getDepartmentDetail,
    path: "/api/departments/dept-engineering",
    schema: DepartmentDetailResponseSchema,
    id: "dept-engineering",
  },
  {
    name: "teams",
    handler: getTeams,
    path: "/api/teams",
    schema: TeamsResponseSchema,
  },
  {
    name: "teams/[id]",
    handler: getTeamDetail,
    path: "/api/teams/team-payments",
    schema: TeamDetailResponseSchema,
    id: "team-payments",
  },
  {
    name: "services",
    handler: getServices,
    path: "/api/services",
    schema: ServicesResponseSchema,
  },
  {
    name: "users",
    handler: getUsers,
    path: "/api/users",
    schema: UsersResponseSchema,
  },
];

const query = (name: string, extra = "") =>
  `${RANGE}${name === "ranking" ? "&tab=departments" : ""}${extra}`;

describe.each(routes)("GET /api/$name", (route) => {
  const url = (q: string) => `${route.path}?${q}`;

  it("returns 400 when the range exceeds 90 days", async () => {
    const res = await call(
      route.handler,
      url("dateFrom=2026-01-01&dateTo=2026-10-02&tab=departments"),
      route.id,
    );
    expect(res.status).toBe(400);
    expect(ApiErrorBodySchema.parse(await res.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  });

  it("returns { data } that validates against the response schema", async () => {
    const res = await call(route.handler, url(query(route.name)), route.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(apiSuccessSchema(route.schema).safeParse(body).success).toBe(true);
  });
});

describe("route specifics", () => {
  it("ranking rejects an unknown tab with 400", async () => {
    const res = await call(getRanking, `/api/ranking?${RANGE}&tab=bogus`);
    expect(res.status).toBe(400);
  });

  it("overview shows idle Provisioned Throughput as non-model cost", async () => {
    const res = await call(getOverview, `/api/overview?${RANGE}`);
    const { data } = await res.json();
    expect(data.totalCost).toBeCloseTo(31);
    expect(data.nonModelCost).toBeCloseTo(21);
    expect(data.nonModelByCategory).toEqual(
      expect.arrayContaining([
        { category: "provisioned-throughput", cost: 20, recurring: true },
      ]),
    );
  });

  it("teams filters by departmentId", async () => {
    const res = await call(
      getTeams,
      `/api/teams?${RANGE}&departmentId=dept-finance`,
    );
    const body = await res.json();
    expect(body.data.teams.map((t: { teamId: string }) => t.teamId)).toEqual([
      "team-ledger",
    ]);
  });

  it("overview carries byModel, trend byModel, mostUsedModel and activeAccounts", async () => {
    const { data } = await (
      await call(getOverview, `/api/overview?${RANGE}`)
    ).json();
    expect(data.byModel).toEqual([
      {
        model: "claude-sonnet",
        cost: 10,
        inputTokens: 1000,
        outputTokens: 500,
        invocations: 2,
      },
    ]);
    expect(data.dailyTrend[0].byModel).toEqual({ "claude-sonnet": 10 });
    expect(data.mostUsedModel).toBe("claude-sonnet");
    expect(data.activeAccounts).toBe(2);
  });

  it("departments/[id] carries topUsers and teamTrend", async () => {
    const { data } = await (
      await call(
        getDepartmentDetail,
        `/api/departments/dept-engineering?${RANGE}`,
        "dept-engineering",
      )
    ).json();
    expect(data.topUsers[0]).toMatchObject({
      userId: "a@x.com",
      cost: 10,
      costEstimated: true,
    });
    expect(data.teamTrend).toEqual([
      {
        date: "2026-10-01",
        teams: [{ teamId: "team-payments", cost: 11, priceMissingCount: 0 }],
      },
    ]);
  });

  it("teams/[id] carries services, users and byModel", async () => {
    const { data } = await (
      await call(
        getTeamDetail,
        `/api/teams/team-payments?${RANGE}`,
        "team-payments",
      )
    ).json();
    expect(data.services[0]).toMatchObject({
      serviceName: "payments-api",
      cost: 10,
      costEstimated: true,
    });
    expect(data.users[0]).toMatchObject({
      userId: "a@x.com",
      cost: 10,
      costEstimated: true,
    });
    expect(data.byModel).toEqual([
      expect.objectContaining({ model: "claude-sonnet", cost: 10 }),
    ]);
  });

  it("returns 500 INTERNAL (generic message) when a stored item is malformed", async () => {
    await putRaw({
      PK: "ACCT#bad",
      SK: "META",
      gsi1pk: "DEPT#dept-engineering",
      gsi1sk: "ACCT#bad",
      accountId: "bad",
      accountName: "",
    });
    const res = await call(
      getDepartmentDetail,
      `/api/departments/dept-engineering?${RANGE}`,
      "dept-engineering",
    );
    expect(res.status).toBe(500);
    const body = ApiErrorBodySchema.parse(await res.json());
    expect(body.error.code).toBe("INTERNAL");
    expect(body.error.message).not.toMatch(/accountName|accountId/);
  });

  it("overview costFinalized is false when a rollup in range is not finalized", async () => {
    await loadFixtures({
      rollups: [
        {
          ...buildRollup({
            date: "2026-10-02",
            accountId: eng.accountId,
            models: { "claude-sonnet": { cost: 1 } },
          }),
          costFinalized: false,
        },
      ],
    });
    const { data } = await (
      await call(getOverview, `/api/overview?${RANGE}`)
    ).json();
    expect(data.costFinalized).toBe(false);
  });
});

// Source: docs/specs/2026-05-15-design-system.md - "Price missing (unit PM1)":
// PM-D1 (priceMissing on a model entry), PM-D2/PM-D4 (priceMissingCount on a
// sum, 0 when none), PM-D3 (absent from the trend), PM-D6; test T-PM2 (one
// case per route of the inventory). Data Model - "Price fields in the schema":
// the flagged entry is stored without `cost`.
// Contract: see lib/aggregate/aggregate.test.ts (price missing block); the
// response schemas in packages/shared gain the same fields.
describe("price missing on the aggregation routes (PM1, T-PM2)", () => {
  const OPUS = "claude-opus";
  const seedFlag = () =>
    loadFixtures({
      rollups: [
        toStoredRollup(
          buildRollup({
            date: "2026-10-02",
            accountId: eng.accountId,
            models: {
              [OPUS]: { cost: 0, priceMissing: true },
              "claude-sonnet": { cost: 2, byUser: { "a@x.com": 2 } },
            },
          }),
        ),
      ],
    });
  const get = async (handler: unknown, url: string, id?: string) =>
    (await (await call(handler, url, id)).json()).data;

  it("without a flagged entry every sum returns priceMissingCount 0 and no model entry is flagged (PM-D4)", async () => {
    const overview = await get(getOverview, `/api/overview?${RANGE}`);
    expect(overview.priceMissingCount).toBe(0);
    expect(overview.byModel.some((m: object) => "priceMissing" in m)).toBe(
      false,
    );
    const depts = await get(getDepartments, `/api/departments?${RANGE}`);
    expect(
      depts.departments.map(
        (d: { priceMissingCount: number }) => d.priceMissingCount,
      ),
    ).toEqual([0, 0]);
    const teams = await get(getTeams, `/api/teams?${RANGE}`);
    expect(
      teams.teams.map(
        (t: { priceMissingCount: number }) => t.priceMissingCount,
      ),
    ).toEqual([0, 0]);
  });

  it("overview: count, flagged byModel row, trend point without the model, topDepartments count", async () => {
    await seedFlag();
    const data = await get(getOverview, `/api/overview?${RANGE}`);
    expect(data.priceMissingCount).toBe(1);
    expect(
      data.byModel.find((m: { model: string }) => m.model === OPUS),
    ).toMatchObject({ cost: 0, priceMissing: true });
    const day = data.dailyTrend.find(
      (p: { date: string }) => p.date === "2026-10-02",
    );
    expect(day.byModel).not.toHaveProperty(OPUS);
    expect(day.priceMissingCount).toBe(1);
    const eng1 = data.topDepartments.find(
      (d: { departmentId: string }) => d.departmentId === "dept-engineering",
    );
    expect(eng1.priceMissingCount).toBe(1);
  });

  it("ranking: departments count without a filter, the flagged row with ?model=", async () => {
    await seedFlag();
    const all = await get(getRanking, `/api/ranking?${RANGE}&tab=departments`);
    const byId = (
      rows: { id: string; priceMissingCount?: number }[],
      id: string,
    ) => rows.find((r) => r.id === id);
    expect(byId(all.rows, "dept-engineering")?.priceMissingCount).toBe(1);
    expect(byId(all.rows, "dept-finance")?.priceMissingCount).toBe(0);
    const one = await get(
      getRanking,
      `/api/ranking?${RANGE}&tab=departments&model=${OPUS}`,
    );
    expect(one.rows).toEqual([
      expect.objectContaining({
        id: "dept-engineering",
        cost: 0,
        priceMissing: true,
      }),
    ]);
  });

  it("departments: count per row", async () => {
    await seedFlag();
    const data = await get(getDepartments, `/api/departments?${RANGE}`);
    const counts = Object.fromEntries(
      data.departments.map(
        (d: { departmentId: string; priceMissingCount: number }) => [
          d.departmentId,
          d.priceMissingCount,
        ],
      ),
    );
    expect(counts).toEqual({ "dept-engineering": 1, "dept-finance": 0 });
  });

  it("departments/[id]: count, teams, trend and the team trend", async () => {
    await seedFlag();
    const data = await get(
      getDepartmentDetail,
      `/api/departments/dept-engineering?${RANGE}`,
      "dept-engineering",
    );
    expect(data.priceMissingCount).toBe(1);
    expect(data.teams[0].priceMissingCount).toBe(1);
    const day = data.dailyTrend.find(
      (p: { date: string }) => p.date === "2026-10-02",
    );
    expect(day.byModel).not.toHaveProperty(OPUS);
    expect(day.priceMissingCount).toBe(1);
    const trend = data.teamTrend.find(
      (t: { date: string }) => t.date === "2026-10-02",
    );
    // Design System - "Coordinator ruling, 2026-12-02 (PM1 review)" (strict
    // PM-D3): a team has no point on a day it has a flagged model.
    expect(trend.teams).toEqual([]);
  });

  it("teams: count per row", async () => {
    await seedFlag();
    const data = await get(getTeams, `/api/teams?${RANGE}`);
    const counts = Object.fromEntries(
      data.teams.map((t: { teamId: string; priceMissingCount: number }) => [
        t.teamId,
        t.priceMissingCount,
      ]),
    );
    expect(counts).toEqual({ "team-payments": 1, "team-ledger": 0 });
  });

  // PM-D2 + PM-D6: per-team counts cannot be summed, so /api/teams carries the
  // distinct count of the returned teams (one model flagged in two teams is 1).
  it("teams: a top-level priceMissingCount counts distinct models across teams, not the sum of the rows (PM-D2, PM-D6)", async () => {
    await seedFlag();
    await loadFixtures({
      rollups: [
        toStoredRollup(
          buildRollup({
            date: "2026-10-02",
            accountId: fin.accountId,
            departmentId: "dept-finance",
            departmentName: "Finance",
            teamId: "team-ledger",
            teamName: "Ledger",
            models: { [OPUS]: { cost: 0, priceMissing: true } },
          }),
        ),
      ],
    });
    const data = await get(getTeams, `/api/teams?${RANGE}`);
    expect(
      data.teams.map((t: { priceMissingCount: number }) => t.priceMissingCount),
    ).toEqual([1, 1]);
    expect(data.priceMissingCount).toBe(1);
  });

  it("teams: the top-level priceMissingCount is 0 when nothing is flagged, and follows the departmentId filter (PM-D4)", async () => {
    expect((await get(getTeams, `/api/teams?${RANGE}`)).priceMissingCount).toBe(
      0,
    );
    await seedFlag();
    const only = await get(
      getTeams,
      `/api/teams?${RANGE}&departmentId=dept-finance`,
    );
    expect(only.priceMissingCount).toBe(0);
  });

  it("teams/[id]: count, accounts, flagged byModel row, trend point", async () => {
    await seedFlag();
    const data = await get(
      getTeamDetail,
      `/api/teams/team-payments?${RANGE}`,
      "team-payments",
    );
    expect(data.priceMissingCount).toBe(1);
    expect(data.accounts[0].priceMissingCount).toBe(1);
    expect(
      data.byModel.find((m: { model: string }) => m.model === OPUS),
    ).toMatchObject({ cost: 0, priceMissing: true });
    const day = data.dailyTrend.find(
      (p: { date: string }) => p.date === "2026-10-02",
    );
    expect(day.byModel).not.toHaveProperty(OPUS);
  });
});
