import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DATES,
  LTEAM,
  SHARED_ALIAS,
  UNLINKED_LTEAM,
  call,
  expectError,
  expectNoSentinels,
  installFake,
  seedViews,
  setToggles,
  setupViewsSuite,
  signInWithRoles,
  stubLiteLLMEnv,
  useEnv,
} from "@/test/fakes/fake-litellm-views";
import { createAppTeam } from "@/lib/data/access/app-teams";
import { putTeamLink } from "@/lib/data/litellm/team-links";
import { ctxAt, ok } from "@/test/support/access-test-support";
import { signInAs } from "@/test/fixtures/scope-fixtures";
import { seedAdminScope } from "@/test/support/matrix-route-support";
import { clearTable } from "@/test/support/test-support";
import type { CallerName } from "@/test/fixtures/scope-fixtures";
import { createFakeLiteLLM } from "@/test/fakes/fake-litellm";
import type { FakeCall, FakeHandler } from "@/test/fakes/fake-litellm";
import {
  SCENARIO,
  SCENARIO_FAKE,
  TEAM_DAILY_SPEND,
  TEAM_DAILY_TOTAL,
  installMemberSumFake,
  memberSumHandler,
  seedBoundMember,
  seedLinkedMembers,
  seedScenario,
  seedUnlinkedTeam,
  userIdsRead,
} from "@/test/support/member-sum-support";
import { holdFetch, macrotask, trackSettled } from "@/test/support/fetch-hold";

// Source: docs/specs/2026-11-10-litellm.md — "Views by role (L3b)" (Organisation
// tab: totals across every linked team via getTeamDailySpend with all linked
// team_ids, per-team table of spend, budget, members), "API routes"
// (/api/litellm/org GET: org-admin, Admin, Auditor), "Reads" (timezone=0, LD20),
// error codes, LD19, LT11, Rules 10.3, 60.23.
//
// Contract for the developer (.../org/route.ts, GET):
//   query: dateFrom, dateTo (DateRangeQuerySchema, 90-day cap -> 400).
//   The 200 shape is the L4b one (docs/specs/2026-11-17-app-teams.md -
//   Organisation view), described above the first L4b case below; it replaced
//   the L3b `teams[]` table.
//   org-admin, Admin, Auditor only; every other caller 403 FORBIDDEN, before
//   query parsing and before any LiteLLM call.
const authMock = vi.hoisted(() => vi.fn());
// Counts membership reads per team and lets a test change what a later read
// returns (membership is read once per team, LD34). Plain functions, so
// vi.restoreAllMocks cannot unset the pass-through.
const membership = vi.hoisted(() => ({
  reads: [] as string[],
  override: null as null | ((teamId: string, nth: number) => string[] | null),
}));
vi.mock("@/lib/data/access/team-member-lookup", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/data/access/team-member-lookup")
    >();
  return {
    ...actual,
    listAllTeamMemberOids: async (teamId: string) => {
      membership.reads.push(teamId);
      const nth = membership.reads.filter((t) => t === teamId).length;
      return (
        membership.override?.(teamId, nth) ??
        actual.listAllTeamMemberOids(teamId)
      );
    },
  };
});
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const state = setupViewsSuite();
beforeEach(() => {
  membership.reads.length = 0;
  membership.override = null;
});
// The views fake plus range spend that differs per team (LD36).
const withRangeSpend = () =>
  installMemberSumFake(state, { teamDaily: TEAM_DAILY_SPEND });
const get = async (query = `?${DATES}`) => {
  stubLiteLLMEnv();
  const { GET } = await import("./route");
  return call(GET, `/api/litellm/org${query}`);
};

describe("GET /api/litellm/org", () => {
  it.each([
    ["orgAdmin", true],
    ["admin", true],
    ["auditor", true],
    ["teamAdminA", false],
    ["deptAdminEng", false],
    ["memberA", false],
    ["viewerNone", false],
    ["noRole", false],
  ] as Array<[CallerName | "noRole", boolean]>)(
    "%s -> allowed: %s (API routes: org-admin, Admin, Auditor)",
    async (who, allowed) => {
      if (who === "noRole") await signInWithRoles([]);
      else signInAs(who);
      const { res, body } = await get();
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      if (allowed) {
        expect(res.status).toBe(200);
        expect(body.data).toBeDefined();
      } else {
        await expectError(res, 403, "FORBIDDEN");
        expect(state.fake.calls).toHaveLength(0);
      }
    },
  );

  it("403 comes before input parsing: a refused caller with a bad range still gets 403 (Rule 10.3)", async () => {
    signInAs("teamAdminA");
    const { res } = await get("?dateFrom=2026-01-01&dateTo=2026-06-01");
    await expectError(res, 403, "FORBIDDEN");
  });

  // L4b (docs/specs/2026-11-17-app-teams.md - Organisation view, AT5):
  //   200 data = { totals: { spend }, daily, enabledOperations,
  //     litellmTeams: [{ litellmTeamId, alias, spend, maxBudget, memberCount,
  //                      linkedAppTeam: { teamId, teamName } | null }],
  //     appTeams: [{ teamId, teamName, spendSource, spend: number | null,
  //                  reason?: "open-team", coverage? }] }          (no `teams`)
  //   Calls: one listProxyTeams, ONE getTeamDailySpend with every proxy team id
  //   (linked or not), one getTeam per proxy team. The total is the LiteLLM
  //   teams' total, never a sum of app teams. A linked app team's spend is its
  //   LiteLLM team row; an unlinked team's is its member sum (coverage given);
  //   unlinked teams are summed smallest first within 200 member reads in all,
  //   and a team that does not fit is `spend: null, reason: "open-team"`.
  // Amended 2026-11-17 (LD36): the rows are range spend from one
  // getTeamDailySpend read per proxy team, so the old single all-teams call
  // is no longer the contract. Reads stay UTC and in the selected range (LD20).
  it("range spend is read per proxy team, linked or not, in UTC for the range, one listProxyTeams (AT5; LD20; LD36)", async () => {
    withRangeSpend();
    signInAs("orgAdmin");
    await get();
    const lists = state.fake.calls.filter((c) => c.path === "/team/list");
    expect(lists).toHaveLength(1);
    const daily = state.fake.calls.filter(
      (c) => c.path === "/team/daily/activity/aggregated",
    );
    const covered = new Set<string>();
    for (const c of daily) {
      const q = new URL(c.url).searchParams;
      expect(q.get("timezone")).toBe("0");
      expect(q.get("start_date")).toBe("2026-11-01");
      expect(q.get("end_date")).toBe("2026-11-14");
      const ids = (q.get("team_ids") ?? "").split(",");
      if (ids.length === 1) covered.add(ids[0] ?? "");
    }
    expect([...covered].sort()).toEqual(
      [...Object.values(LTEAM), UNLINKED_LTEAM].sort(),
    );
  });

  // (LD36; app-teams - Organisation view; LT27): every Spend figure is the
  // selected range. The views fake's team_info.spend is 12.5 for every team, so
  // the budget-period figure cannot pass for a range figure.
  it("totals.spend equals the sum of the LiteLLM teams rows for the range, and each row is that team's range spend, not team_info.spend (LD36; LT27)", async () => {
    withRangeSpend();
    signInAs("orgAdmin");
    const { body } = await get();
    const rows = body.data.litellmTeams as Array<{
      litellmTeamId: string;
      spend: number;
    }>;
    for (const r of rows) {
      expect(r.spend, r.litellmTeamId).toBe(
        TEAM_DAILY_SPEND[r.litellmTeamId as keyof typeof TEAM_DAILY_SPEND],
      );
    }
    const rowSum = rows.reduce((sum, r) => sum + r.spend, 0);
    expect(rowSum).toBe(TEAM_DAILY_TOTAL);
    expect(body.data.totals.spend).toBe(rowSum);
    expect(body.data.daily[0]).toMatchObject({
      date: "2026-11-02",
      spend: TEAM_DAILY_TOTAL,
    });
    expect(body.data).not.toHaveProperty("teams");
  });

  it("a linked app team row carries its LiteLLM team's range spend from getTeamDailySpend, not team_info.spend (LD36; Organisation view)", async () => {
    withRangeSpend();
    signInAs("auditor");
    const { body } = await get();
    const rows = body.data.appTeams as Array<Record<string, unknown>>;
    const spendOf = (id: string) => rows.find((r) => r.teamId === id)?.spend;
    expect(spendOf("team-a")).toBe(2);
    expect(spendOf("team-b")).toBe(3);
    expect(spendOf("team-c")).toBe(0.5);
    expect(spendOf("team-m")).toBe(0.25);
  });

  it("the LiteLLM teams table lists every proxy team with alias, range spend, budget and members; an unlinked LiteLLM team appears with no app team (Organisation view; LD36)", async () => {
    withRangeSpend();
    signInAs("auditor");
    const { body } = await get();
    const rows = body.data.litellmTeams as Array<{
      litellmTeamId: string;
      alias: string | null;
      spend: number;
      maxBudget: number | null;
      memberCount: number;
      linkedAppTeam: { teamId: string; teamName: string } | null;
    }>;
    expect(rows.map((r) => r.litellmTeamId).sort()).toEqual(
      [...Object.values(LTEAM), UNLINKED_LTEAM].sort(),
    );
    const linked = rows.find((r) => r.litellmTeamId === LTEAM["team-a"])!;
    expect(linked).toMatchObject({
      alias: "Alpha",
      spend: 2,
      maxBudget: 100,
      memberCount: 1,
      linkedAppTeam: { teamId: "team-a", teamName: "A" },
    });
    const shared = rows.find((r) => r.litellmTeamId === UNLINKED_LTEAM)!;
    expect(shared).toMatchObject({ alias: SHARED_ALIAS, linkedAppTeam: null });
    expectNoSentinels(body);
  });

  it("the app teams table lists every app team: a linked team carries its LiteLLM team row's spend, an unlinked team its member sum with coverage (Organisation view)", async () => {
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      teamDaily: TEAM_DAILY_SPEND,
    });
    signInAs("admin");
    const { body } = await get();
    const rows = body.data.appTeams as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.teamId).sort()).toEqual([
      "team-a",
      "team-b",
      "team-c",
      "team-m",
      "team-u",
    ]);
    const a = rows.find((r) => r.teamId === "team-a")!;
    expect(a).toMatchObject({
      teamName: "A",
      spendSource: "litellm-team",
      spend: 2,
    });
    const u = rows.find((r) => r.teamId === "team-u")!;
    expect(u).toMatchObject({
      spendSource: "member-sum",
      spend: SCENARIO.total,
      coverage: SCENARIO.coverage,
    });
    expect(u).not.toHaveProperty("reason");
  });

  // Source: docs/specs/2026-11-17-app-teams.md - "Teams without an AWS account"
  // and "Organisation view" (the app teams table lists every app team; an
  // unlinked one shows the member sum, source "Sum of members"; a team with no
  // AWS account has no Bedrock figure). The route builds appTeams from the team
  // directory (M2 design 1, group M2-b).
  describe("a created team (App Teams; Organisation view)", () => {
    const makeCreated = async () =>
      ok(
        await createAppTeam(
          {
            name: "Guild",
            departmentId: "dept-eng",
            departmentName: "Engineering",
          },
          ctxAt(undefined, "req-org-created"),
        ),
      ).teamId;

    it("an unlinked created team is listed with the member-sum source and its members' spend, and only the app-team fields (no Bedrock figure)", async () => {
      const created = await makeCreated();
      await seedBoundMember(created, {
        oid: "oid-guild-1",
        litellmUserId: SCENARIO.luserU1,
      });
      installMemberSumFake(state, {
        ...SCENARIO_FAKE,
        teamDaily: TEAM_DAILY_SPEND,
      });
      signInAs("admin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      const row = (body.data.appTeams as Array<Record<string, unknown>>).find(
        (r) => r.teamId === created,
      )!;
      expect(row).toMatchObject({
        teamName: "Guild",
        spendSource: "member-sum",
        spend: 3.5,
      });
      expect(Object.keys(row).sort()).toEqual([
        "coverage",
        "spend",
        "spendSource",
        "teamId",
        "teamName",
      ]);
      expect(body.data.totals.spend).toBe(TEAM_DAILY_TOTAL);
    });

    // Source: Design System - "Team page member list (unit TMV1)", TMV-D3
    // coordinator ruling: the Organisation answer carries no role or joinedAt.
    it("the Organisation answer carries no role or joinedAt for any team, though a lead exists (TMV-D3 ruling; T-TMV1)", async () => {
      const created = await makeCreated();
      await seedBoundMember(created, {
        oid: "oid-guild-1",
        litellmUserId: SCENARIO.luserU1,
      });
      await seedAdminScope("oid-guild-1", "team", created);
      installMemberSumFake(state, {
        ...SCENARIO_FAKE,
        teamDaily: TEAM_DAILY_SPEND,
      });
      signInAs("admin");

      const { res, body } = await get();

      expect(res.status).toBe(200);
      expect(JSON.stringify(body)).not.toMatch(/joinedAt|"role"/);
    });

    it("a created team linked to a LiteLLM team shows that team's range spend, and the LiteLLM row names the created team (Organisation view)", async () => {
      const created = await makeCreated();
      ok(
        await putTeamLink(
          {
            teamId: created,
            litellmTeamId: UNLINKED_LTEAM,
            version: null,
          },
          ctxAt(undefined, "req-org-created-link"),
        ),
      );
      installMemberSumFake(state, {
        ...SCENARIO_FAKE,
        teamDaily: TEAM_DAILY_SPEND,
      });
      signInAs("orgAdmin");
      const { body } = await get();
      const row = (body.data.appTeams as Array<Record<string, unknown>>).find(
        (r) => r.teamId === created,
      );
      expect(row).toMatchObject({
        teamName: "Guild",
        spendSource: "litellm-team",
        spend: TEAM_DAILY_SPEND[UNLINKED_LTEAM],
      });
      const lrow = (
        body.data.litellmTeams as Array<{
          litellmTeamId: string;
          linkedAppTeam: unknown;
        }>
      ).find((t) => t.litellmTeamId === UNLINKED_LTEAM);
      expect(lrow?.linkedAppTeam).toEqual({
        teamId: created,
        teamName: "Guild",
      });
    });
  });

  it("the headline total never includes the app teams' member sums: an unlinked team with spend leaves it unchanged (AT5, ATT5)", async () => {
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      teamDaily: TEAM_DAILY_SPEND,
    });
    signInAs("admin");
    const { body } = await get();
    expect(body.data.totals.spend).toBe(TEAM_DAILY_TOTAL);
    const appSum = (body.data.appTeams as Array<{ spend: number | null }>)
      .map((r) => r.spend ?? 0)
      .reduce((a, b) => a + b, 0);
    expect(appSum).not.toBe(body.data.totals.spend);
  });

  describe("read budget: 200 member reads per request (AT6)", () => {
    it("sums unlinked teams smallest first; a team that does not fit is spend null with reason open-team", async () => {
      await seedScenario();
      await seedUnlinkedTeam("team-y", 6);
      await seedUnlinkedTeam("team-x", 7);
      await seedUnlinkedTeam("team-z", 8);
      await seedLinkedMembers("team-y", 60);
      await seedLinkedMembers("team-x", 150);
      for (let n = 1; n <= 201; n += 1) {
        await seedBoundMember("team-z", {
          oid: `oid-z-${n}`,
          litellmUserId: `lu-z-${n}`,
        });
      }
      const tracker = installMemberSumFake(state, SCENARIO_FAKE);
      signInAs("admin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      const rows = body.data.appTeams as Array<Record<string, unknown>>;
      const byId = (id: string) => rows.find((r) => r.teamId === id)!;
      expect(byId("team-u").spend).toBe(SCENARIO.total);
      expect(byId("team-y")).toMatchObject({ spendSource: "member-sum" });
      expect(typeof byId("team-y").spend).toBe("number");
      for (const id of ["team-x", "team-z"]) {
        expect(byId(id)).toMatchObject({
          spendSource: "member-sum",
          spend: null,
          reason: "open-team",
        });
      }
      const reads = state.fake.calls.filter(
        (c) => c.path === "/user/daily/activity",
      );
      expect(reads.length).toBeLessThanOrEqual(200);
      expect(reads).toHaveLength(2 + 60);
      expect(tracker.max).toBeLessThanOrEqual(5);
    });

    it("a team over the 200-member cap is an open-team row here, not a 422 (Organisation view; the 422 is the Team page's)", async () => {
      await seedUnlinkedTeam("team-z", 8);
      for (let n = 1; n <= 201; n += 1) {
        await seedBoundMember("team-z", {
          oid: `oid-z-${n}`,
          litellmUserId: `lu-z-${n}`,
        });
      }
      installMemberSumFake(state);
      signInAs("admin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      const z = (body.data.appTeams as Array<Record<string, unknown>>).find(
        (r) => r.teamId === "team-z",
      );
      expect(z).toMatchObject({ spend: null, reason: "open-team" });
    });
  });

  // (LD34 amended 2026-11-17): membership is read once per team and the
  // list is passed to the sum, so a team that crosses 200 between two reads is
  // judged on the one read. The override makes any second read return 201
  // members; the old code's second read threw TOO_MANY_MEMBERS (a 422 for the
  // whole Organisation view).
  it("membership is read once per team; a second read that would show 201 members changes nothing, no 422 (LD34; Organisation view)", async () => {
    await seedUnlinkedTeam("team-w", 7);
    await seedLinkedMembers("team-w", 150);
    membership.override = (teamId, nth) =>
      teamId === "team-w" && nth >= 2
        ? Array.from({ length: 201 }, (_, n) => `oid-late-${n}`)
        : null;
    installMemberSumFake(state);
    signInAs("admin");
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(membership.reads.filter((t) => t === "team-w")).toHaveLength(1);
    const w = (body.data.appTeams as Array<Record<string, unknown>>).find(
      (r) => r.teamId === "team-w",
    );
    expect(w).toMatchObject({ spendSource: "member-sum", spend: 0 });
    expect(w).not.toHaveProperty("reason");
  });

  it("a team seen at 201 members by its one read is an open-team row, never a 422 (LD34)", async () => {
    await seedUnlinkedTeam("team-w", 7);
    membership.override = (teamId, nth) =>
      teamId === "team-w" && nth === 1
        ? Array.from({ length: 201 }, (_, n) => `oid-late-${n}`)
        : null;
    installMemberSumFake(state);
    signInAs("admin");
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(membership.reads.filter((t) => t === "team-w")).toHaveLength(1);
    const w = (body.data.appTeams as Array<Record<string, unknown>>).find(
      (r) => r.teamId === "team-w",
    );
    expect(w).toMatchObject({ spend: null, reason: "open-team" });
  });

  // (LD34 amended): the 200 counts every LiteLLM call. Each member below has
  // no stored LiteLLM user id, so reading one costs a findUserByEmail and a
  // spend read. 50 + 60 members is 110 spend reads (fits a spend-only count)
  // but 220 calls with the lookups (does not).
  it("email lookups and per-team daily reads count toward the 200-call budget; the team that does not fit is open-team and the request stays within 200 calls (LD34)", async () => {
    const emailLookup: Record<string, { user_id: string; user_email: string }> =
      {};
    const seedLookupTeam = async (
      teamId: string,
      account: number,
      n: number,
    ) => {
      await seedUnlinkedTeam(teamId, account);
      for (let i = 1; i <= n; i += 1) {
        const email = `${teamId}-${i}@company.com`;
        await seedBoundMember(teamId, { oid: `oid-${teamId}-${i}`, email });
        emailLookup[email] = {
          user_id: `lu-${teamId}-${i}`,
          user_email: email,
        };
      }
    };
    await seedLookupTeam("team-x", 7, 50);
    await seedLookupTeam("team-y", 8, 60);
    installMemberSumFake(state, { emailLookup, teamDaily: TEAM_DAILY_SPEND });
    signInAs("admin");
    const { res, body } = await get();
    expect(res.status).toBe(200);
    const rows = body.data.appTeams as Array<Record<string, unknown>>;
    const byId = (id: string) => rows.find((r) => r.teamId === id);
    expect(typeof byId("team-x")?.spend).toBe("number");
    expect(byId("team-y")).toMatchObject({ spend: null, reason: "open-team" });
    expect(
      state.fake.calls.filter((c) => c.path === "/user/list").length,
    ).toBeGreaterThan(0);
    expect(state.fake.calls.length).toBeLessThanOrEqual(200);
  });

  // (LD34 amended; LiteLLM spec - Combined usage ->
  // LiteLLM reads used, Person): getUserDailySpend pages (page_size 1000,
  // has_more), and every page is one LiteLLM call against the 200 of a request.
  // Each member below has a stored LiteLLM user id and 3 pages of daily rows.
  // team-big (70 members) needs 210 page reads: it cannot fit in 200 under any
  // counting, so it is an open-team row (no partial sum) and the request stays
  // within 200 calls (LD34 amended 2026-11-17: the per-member
  // reservation in the sum bounds the request; a team that runs out partway is
  // open-team with no partial sum). team-small (2 members, 6 pages) always fits and is summed
  // over every page.
  describe("pages count toward the 200-call budget (LD34)", () => {
    it("a team whose paged member reads would exceed 200 calls is open-team, never a partial sum, and the request makes at most 200 calls", async () => {
      await seedUnlinkedTeam("team-small", 7);
      await seedUnlinkedTeam("team-big", 8);
      await seedLinkedMembers("team-small", 2);
      await seedLinkedMembers("team-big", 70);
      installMemberSumFake(state, {
        teamDaily: TEAM_DAILY_SPEND,
        pagedDaily: 3,
      });
      signInAs("admin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      const rows = body.data.appTeams as Array<Record<string, unknown>>;
      const byId = (id: string) => rows.find((r) => r.teamId === id);
      expect(byId("team-small")).toMatchObject({
        spendSource: "member-sum",
        spend: 6,
      });
      expect(byId("team-big")).toMatchObject({
        spendSource: "member-sum",
        spend: null,
        reason: "open-team",
      });
      expect(state.fake.calls.length).toBeLessThanOrEqual(200);
    });

    it("a team that fits is summed over every page of every member and each page is read (control)", async () => {
      await seedUnlinkedTeam("team-small", 7);
      await seedLinkedMembers("team-small", 5);
      installMemberSumFake(state, {
        teamDaily: TEAM_DAILY_SPEND,
        pagedDaily: 3,
      });
      signInAs("admin");
      const { body } = await get();
      const rows = body.data.appTeams as Array<Record<string, unknown>>;
      expect(rows.find((r) => r.teamId === "team-small")?.spend).toBe(15);
      expect(
        state.fake.calls.filter((c) => c.path === "/user/daily/activity"),
      ).toHaveLength(15);
    });
  });

  it("a failing member read fails the request: 503, no partial table (AT7)", async () => {
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      failUsers: [SCENARIO.luserU1],
    });
    signInAs("admin");
    const { res } = await get();
    await expectError(res, 503, "LITELLM_UNAVAILABLE");
  });

  // LT25 (amended 2026-11-17) / LD34: on the first failed read no new LiteLLM
  // read starts and the in-flight ones settle before the response. u1's read
  // fails while u2's email lookup is in flight (held); u2's spend read must
  // never start and the 503 must wait for the lookup.
  it("on a failed member read no new read starts and the response waits for the in-flight one (LT25; LD34; AT7)", async () => {
    await seedScenario();
    installMemberSumFake(state, {
      ...SCENARIO_FAKE,
      failUsers: [SCENARIO.luserU1],
    });
    const failing = holdFetch(
      (u) =>
        u.pathname === "/user/daily/activity" &&
        u.searchParams.get("user_id") === SCENARIO.luserU1,
    );
    const lookup = holdFetch(
      (u) =>
        u.pathname === "/user/list" &&
        u.searchParams.get("user_email") === SCENARIO.u2.email,
    );
    signInAs("admin");
    const request = get();
    const answered = trackSettled(request);
    await Promise.all([failing.arrived, lookup.arrived]);
    failing.release();
    await failing.settled;
    await macrotask();
    expect(answered()).toBe(false);
    lookup.release();
    const { res } = await request;
    await expectError(res, 503, "LITELLM_UNAVAILABLE");
    const atResponse = state.fake.calls.length;
    await macrotask();
    await macrotask();
    expect(state.fake.calls).toHaveLength(atResponse);
    expect(userIdsRead(state)).toEqual([SCENARIO.luserU1]);
  });

  it("a disabled listProxyTeams is 403 OPERATION_DISABLED before any LiteLLM call (Allowlist changes; LD19)", async () => {
    await setToggles({ listProxyTeams: false });
    signInAs("orgAdmin");
    const { res } = await get();
    await expectError(res, 403, "OPERATION_DISABLED");
    expect(state.fake.calls).toHaveLength(0);
  });

  it("reports enabledOperations (Toggles narrow only)", async () => {
    signInAs("admin");
    const { body } = await get();
    expect(body.data.enabledOperations).toContain("getTeamDailySpend");
  });

  it("a disabled getTeamDailySpend is 403 OPERATION_DISABLED before any LiteLLM call (LD19)", async () => {
    await setToggles({ getTeamDailySpend: false });
    signInAs("admin");
    const { res } = await get();
    await expectError(res, 403, "OPERATION_DISABLED");
    expect(state.fake.calls).toHaveLength(0);
  });

  it("a LiteLLM outage is 503 LITELLM_UNAVAILABLE without upstream detail (error codes; LT12)", async () => {
    installFake(state, { outage: true });
    signInAs("admin");
    const { res, text } = await get();
    await expectError(res, 503, "LITELLM_UNAVAILABLE");
    expect(text).not.toContain("fetch failed");
  });

  // LD37 (docs/specs/2026-11-10-litellm.md, Decisions; Design System -
  // LiteLLM Page, States): not configured is an explicit 200 state, never a
  // silent empty and never a 503. Marker contract: `configured: false` is sent
  // only when not configured; a configured response carries `configured: true`
  // (asserted below). Genuine failures keep their 503 (Rule 60.17).
  describe("LiteLLM not configured (LD37; Design System - LiteLLM Page, States)", () => {
    const expectUnconfigured = async (data: Record<string, unknown>) => {
      expect(data.configured).toBe(false);
      expect(data.litellmTeams).toEqual([]);
      // OC1 (Design System - LiteLLM Organisation spend chart, T-OC1): the
      // new totals are 0, never absent, and dailyByTeam is empty.
      expect(data.totals).toEqual({
        spend: 0,
        requests: 0,
        tokens: 0,
        failedRequests: 0,
        // OC2 (T-OC8): the ok count is 0 too, never absent.
        successfulRequests: 0,
      });
      expect(data.daily).toEqual([]);
      expect(data.dailyByTeam).toEqual([]);
      // OC3 (LiteLLM spec - Reads, The model breakdown, T-OC15): the not
      // configured answer carries empty lists; otherModels is absent or
      // count 0 with no days.
      expect(data.dailyByModel).toEqual([]);
      expect(data.dailyUnattributed).toEqual([]);
      expect((data.otherModels ?? { count: 0, daily: [] }) as unknown).toEqual({
        count: 0,
        daily: [],
      });
      const rows = data.appTeams as Array<Record<string, unknown>>;
      expect(rows.map((r) => r.teamId).sort()).toEqual([
        "team-a",
        "team-b",
        "team-c",
        "team-m",
        "team-u",
      ]);
      for (const r of rows) {
        expect(r.spend, String(r.teamId)).toBeNull();
        expect(r.spendSource).toBe(
          r.teamId === "team-u" ? "member-sum" : "litellm-team",
        );
      }
      expect(state.fake.calls).toHaveLength(0);
    };

    it.each(["orgAdmin", "admin", "auditor"] as const)(
      "%s: no stored connection is 200 configured:false, app teams with spend null, no LiteLLM call (LD37)",
      async (who) => {
        await clearTable();
        await seedViews({ connection: false });
        signInAs(who);
        const { res, body } = await get();
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        await expectUnconfigured(body.data);
      },
    );

    it("no service key is 200 configured:false with the same shape and no LiteLLM call (LD37)", async () => {
      useEnv({ LITELLM_SERVICE_KEY: "" });
      signInAs("admin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      await expectUnconfigured(body.data);
    });

    it("no stored connection with listProxyTeams disabled is 403 OPERATION_DISABLED, not configured:false (LD19 before LD37)", async () => {
      await clearTable();
      await seedViews({ connection: false });
      await setToggles({ listProxyTeams: false });
      signInAs("orgAdmin");
      const { res } = await get();
      await expectError(res, 403, "OPERATION_DISABLED");
      expect(state.fake.calls).toHaveLength(0);
    });

    it("a configured response carries configured:true (LD37)", async () => {
      signInAs("admin");
      const { body } = await get();
      expect(body.data.configured).toBe(true);
    });

    it("a configured but unreachable LiteLLM is still 503 LITELLM_UNAVAILABLE (LD37; Rule 60.17)", async () => {
      installFake(state, { outage: true });
      signInAs("admin");
      const { res } = await get();
      await expectError(res, 503, "LITELLM_UNAVAILABLE");
    });
  });

  // Unit OC1 - Design System, "LiteLLM Organisation spend chart" (T-OC1);
  // LiteLLM spec - API routes, /api/litellm/org (OC1 note), LD34/LD36 (call
  // budget), LD42, LT1 (no key, key alias or per-user figure). The views fake
  // answers each proxy team's range read with one row on 2026-11-02 of
  // api_requests 1, total_tokens 15, failed_requests 0 and the team's spend
  // (TEAM_DAILY_SPEND), over five proxy teams.
  describe("spend over time (OC1; Design System - LiteLLM Organisation spend chart, T-OC1)", () => {
    type Row = {
      date: string;
      spend: number;
      requests?: number;
      tokens?: number;
    };
    type TeamSeries = {
      litellmTeamId: string;
      alias: string | null;
      daily: Row[];
    };
    const TEAMS = 5;

    it("daily carries per-day requests and tokens and totals carry requests, tokens and failedRequests (T-OC1)", async () => {
      withRangeSpend();
      signInAs("orgAdmin");
      const { body } = await get();
      expect(body.data.daily).toEqual([
        {
          date: "2026-11-02",
          spend: TEAM_DAILY_TOTAL,
          requests: TEAMS,
          tokens: 15 * TEAMS,
        },
      ]);
      expect(body.data.totals).toEqual({
        spend: TEAM_DAILY_TOTAL,
        requests: TEAMS,
        tokens: 15 * TEAMS,
        failedRequests: 0,
        // OC2 (T-OC8): the fake's successful_requests is 1 per team day.
        successfulRequests: TEAMS,
      });
    });

    it("dailyByTeam has one entry per proxy team with its alias, and for every day the teams sum to daily within 1e-6 (T-OC1)", async () => {
      withRangeSpend();
      signInAs("orgAdmin");
      const { body } = await get();
      const byTeam = body.data.dailyByTeam as TeamSeries[];
      expect(byTeam.map((t) => t.litellmTeamId).sort()).toEqual(
        [...Object.values(LTEAM), UNLINKED_LTEAM].sort(),
      );
      expect(
        byTeam.find((t) => t.litellmTeamId === UNLINKED_LTEAM)?.alias,
      ).toBe(SHARED_ALIAS);
      expect(
        byTeam.find((t) => t.litellmTeamId === LTEAM["team-a"])?.alias,
      ).toBe("Alpha");
      for (const t of byTeam) {
        const dates = t.daily.map((d) => d.date);
        expect(dates, t.litellmTeamId).toEqual([...dates].sort());
      }
      for (const day of body.data.daily as Row[]) {
        for (const field of ["spend", "requests", "tokens"] as const) {
          const sum = byTeam.reduce(
            (acc, t) =>
              acc + (t.daily.find((d) => d.date === day.date)?.[field] ?? 0),
            0,
          );
          expect(
            Math.abs(sum - (day[field] ?? 0)),
            `${day.date} ${field}`,
          ).toBeLessThan(1e-6);
        }
      }
    });

    it("each team's days sum to its LiteLLM teams row spend (T-OC1; LD36)", async () => {
      withRangeSpend();
      signInAs("auditor");
      const { body } = await get();
      const byTeam = body.data.dailyByTeam as TeamSeries[];
      const rows = body.data.litellmTeams as Array<{
        litellmTeamId: string;
        spend: number;
      }>;
      expect(byTeam).toHaveLength(rows.length);
      for (const r of rows) {
        const team = byTeam.find((t) => t.litellmTeamId === r.litellmTeamId);
        const sum = (team?.daily ?? []).reduce((a, d) => a + d.spend, 0);
        expect(Math.abs(sum - r.spend), r.litellmTeamId).toBeLessThan(1e-6);
      }
    });

    it("dailyByTeam entries carry only litellmTeamId, alias and daily, and a day only date, spend, requests, tokens: no key, key alias or user figure (T-OC1; LT1)", async () => {
      withRangeSpend();
      signInAs("admin");
      const { body } = await get();
      const byTeam = body.data.dailyByTeam as TeamSeries[];
      expect(byTeam.length).toBeGreaterThan(0);
      for (const t of byTeam) {
        expect(Object.keys(t).sort()).toEqual([
          "alias",
          "daily",
          "litellmTeamId",
        ]);
        for (const d of t.daily) {
          expect(Object.keys(d).sort()).toEqual([
            "date",
            "requests",
            "spend",
            "tokens",
          ]);
        }
      }
      expectNoSentinels(body);
    });

    // Measured on the unchanged route (temp/run-oc1/red-r1.txt): one
    // /team/list, one /team/info and one /team/daily/activity/aggregated per
    // proxy team (5): 1 + 5 + 5 = 11. The new fields add no call.
    it("no LiteLLM call is added: the range read still costs 11 calls (T-OC1; LD34; LD36)", async () => {
      withRangeSpend();
      signInAs("orgAdmin");
      await get();
      expect(state.fake.calls).toHaveLength(11);
    });
  });

  // Unit OC2 - Design System, "LiteLLM Organisation spend chart", the
  // 2026-11-26 comparison (T-OC8); LiteLLM spec - API routes, /api/litellm/org
  // (OC2 note). The views fake answers each proxy team's range read with one
  // day carrying api_requests 1, successful_requests 1, failed_requests 0 and
  // total_tokens 15. The role table is proven by the table above and the
  // route-contract registry; the 11-call guard by the OC1 describe above
  // (T-OC1, LD34) - neither is repeated here.
  describe("usage per team and ok requests (OC2; Design System - LiteLLM Organisation spend chart, T-OC8)", () => {
    type TeamRow = {
      litellmTeamId: string;
      requests?: number;
      tokens?: number;
    };
    type TeamSeries = {
      litellmTeamId: string;
      daily: Array<{ requests?: number; tokens?: number }>;
    };

    it("totals.successfulRequests is the sum of the fake's successful_requests over the range (T-OC8)", async () => {
      withRangeSpend();
      signInAs("orgAdmin");
      const { body } = await get();
      const byTeam = body.data.dailyByTeam as unknown[];
      // one successful request per proxy team and day in the fake
      expect(body.data.totals.successfulRequests).toBe(byTeam.length);
      expect(body.data.totals.successfulRequests).toBeGreaterThan(0);
    });

    it("each litellmTeams entry's requests and tokens equal the sums of that team's dailyByTeam days (T-OC8; LD36)", async () => {
      withRangeSpend();
      signInAs("auditor");
      const { body } = await get();
      const rows = body.data.litellmTeams as TeamRow[];
      const byTeam = body.data.dailyByTeam as TeamSeries[];
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        const days = byTeam.find(
          (t) => t.litellmTeamId === r.litellmTeamId,
        )?.daily;
        const sum = (f: "requests" | "tokens") =>
          (days ?? []).reduce((a, d) => a + (d[f] ?? 0), 0);
        expect(r.requests, `${r.litellmTeamId} requests`).toBe(sum("requests"));
        expect(r.tokens, `${r.litellmTeamId} tokens`).toBe(sum("tokens"));
        expect(r.requests).toBeGreaterThan(0);
      }
    });
  });

  // Unit OC3 - LiteLLM spec, Reads, "The model breakdown" (T-OC15), API routes
  // (/api/litellm/org, OC3 note), LT1, LT38, LD34/LD36. The fake answers each
  // proxy team's own range read with the rows below (a team not listed: no
  // rows); every row and model entry also carries api_keys, entities and
  // api_key_breakdown/metadata holding sentinels. The role table is proven by
  // the table at the top and the route registry, the 11-call guard by the OC1
  // describe (T-OC1) - neither is repeated here.
  describe("model breakdown (OC3; LiteLLM spec - Reads, The model breakdown, T-OC15)", () => {
    type M = [spend: number, requests: number, tokens: number];
    type DayRow = {
      date: string;
      spend: number;
      requests: number;
      tokens: number;
    };
    type ModelSeries = { name: string; daily: DayRow[] };
    const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const E = "99999999-9999-4999-8999-999999999999";
    const metricsOf = ([spend, requests, tokens]: M) => ({
      spend,
      api_requests: requests,
      successful_requests: requests,
      failed_requests: 0,
      total_tokens: tokens,
      prompt_tokens: 1,
      completion_tokens: 2,
    });
    const loose = (m: M) => ({
      "sk-KEY-VALUE-SENTINEL": { metrics: metricsOf(m) },
    });
    const upstreamDay = (
      date: string,
      total: M,
      models?: Record<string, M>,
    ) => ({
      date,
      metrics: metricsOf(total),
      api_keys: loose(total),
      entities: { "DAILY-SENTINEL": { metrics: metricsOf(total) } },
      ...(models
        ? {
            breakdown: {
              models: Object.fromEntries(
                Object.entries(models).map(([name, m]) => [
                  name,
                  {
                    metrics: metricsOf(m),
                    api_key_breakdown: {
                      "SECRET-HASH-SENTINEL": { metrics: metricsOf(m) },
                    },
                    metadata: { "MEMBERSHIP-SENTINEL": "meta" },
                  },
                ]),
              ),
              api_keys: loose(total),
              entities: { "DAILY-SENTINEL": {} },
            },
          }
        : {}),
    });
    const install = (rowsOf: Record<string, unknown[]>) => {
      const base = memberSumHandler({});
      const handler: FakeHandler = (call: FakeCall, attempt: number) => {
        if (
          call.method === "GET" &&
          call.path === "/team/daily/activity/aggregated"
        ) {
          const ids = (new URL(call.url).searchParams.get("team_ids") ?? "")
            .split(",")
            .filter(Boolean);
          if (ids.length === 1) {
            return {
              status: 200,
              body: { results: rowsOf[ids[0] ?? ""] ?? [], metadata: {} },
            };
          }
        }
        return base(call, attempt);
      };
      state.fake = createFakeLiteLLM(handler);
      vi.stubGlobal("fetch", state.fake.fetch);
    };
    const rangeReads = () =>
      state.fake.calls.filter(
        (c) => c.path === "/team/daily/activity/aggregated",
      );
    const answer = async () => {
      signInAs("orgAdmin");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      return body.data as {
        dailyByModel?: ModelSeries[];
        otherModels?: { count: number; daily: DayRow[] };
        dailyUnattributed?: DayRow[];
      };
    };
    const day = (
      date: string,
      spend: number,
      requests: number,
      tokens: number,
    ) => ({
      date,
      spend,
      requests,
      tokens,
    });

    const SCENARIO_ROWS = {
      [A]: [
        upstreamDay("2026-11-02", [2, 4, 40], {
          "gpt-a": [1.5, 3, 30],
          "claude-x": [0.25, 1, 10],
        }),
      ],
      [B]: [
        upstreamDay("2026-11-02", [3, 4, 40], {
          "gpt-a": [1, 2, 20],
          "claude-x": [2, 2, 20],
        }),
        upstreamDay("2026-11-03", [1, 1, 10], { "claude-x": [1, 1, 10] }),
      ],
      [C]: [
        upstreamDay("2026-11-03", [0.5, 2, 20], {
          "tie-b": [0.25, 1, 10],
          "tie-a": [0.25, 1, 10],
        }),
      ],
      [D]: [
        upstreamDay("2026-11-04", [0.25, 1, 15]),
        upstreamDay("2026-11-06", [0.5000001, 1, 10], {
          "gpt-a": [0.5, 1, 10],
        }),
      ],
      [E]: [upstreamDay("2026-11-05", [1, 1, 10], { "gpt-a": [0.5, 3, 10] })],
    };

    it("dailyByModel sums each name over all teams per day, ordered by range spend then name, days by date, from the same reads (T-OC15)", async () => {
      install(SCENARIO_ROWS);
      const data = await answer();
      // gpt-a 3.5, claude-x 3.25, then the tie of 0.25 by name (tie-a first).
      expect(data.dailyByModel).toEqual([
        {
          name: "gpt-a",
          daily: [
            day("2026-11-02", 2.5, 5, 50),
            day("2026-11-05", 0.5, 3, 10),
            day("2026-11-06", 0.5, 1, 10),
          ],
        },
        {
          name: "claude-x",
          daily: [day("2026-11-02", 2.25, 3, 30), day("2026-11-03", 1, 1, 10)],
        },
        { name: "tie-a", daily: [day("2026-11-03", 0.25, 1, 10)] },
        { name: "tie-b", daily: [day("2026-11-03", 0.25, 1, 10)] },
      ]);
      // Fewer than thirty names: nothing is folded into otherModels.
      expect(data.otherModels?.count ?? 0).toBe(0);
      expect(data.otherModels?.daily ?? []).toEqual([]);
      // No call is added: one range read per proxy team (T-OC15; LD34).
      expect(rangeReads()).toHaveLength(5);
    });

    it("dailyUnattributed is, per day, the day's total less its models per metric (never below 0), only when a metric is above 1e-6 (T-OC15)", async () => {
      install(SCENARIO_ROWS);
      const data = await answer();
      // 11-02: spend 5 - 4.75; 11-03: fully attributed (absent); 11-04: no
      // breakdown; 11-05: models' requests 3 exceed the total 1 (0, not -2);
      // 11-06: the gap is 1e-7 (absent).
      expect(data.dailyUnattributed).toEqual([
        day("2026-11-02", 0.25, 0, 0),
        day("2026-11-04", 0.25, 1, 15),
        day("2026-11-05", 0.5, 0, 0),
      ]);
    });

    it("no key, key alias, entity or metadata key or value from the upstream rows is in the answer (T-OC15; LT1; LT38)", async () => {
      install(SCENARIO_ROWS);
      signInAs("auditor");
      const { res, body } = await get();
      expect(res.status).toBe(200);
      expectNoSentinels(body);
      const text = JSON.stringify(body);
      for (const key of ["api_key", "entities", "metadata", "providers"]) {
        expect(text, key).not.toContain(key);
      }
      for (const m of body.data.dailyByModel as ModelSeries[]) {
        expect(Object.keys(m).sort()).toEqual(["daily", "name"]);
        for (const d of m.daily) {
          expect(Object.keys(d).sort()).toEqual([
            "date",
            "requests",
            "spend",
            "tokens",
          ]);
        }
      }
    });

    it("thirty names at most: the rest are summed per day into otherModels with their count (T-OC15)", async () => {
      // m-NN spends (33 - NN) / 4: m-01 is the largest, m-32 the smallest.
      const names = Array.from({ length: 32 }, (_, i) => i + 1);
      const nameOf = (n: number) => `m-${String(n).padStart(2, "0")}`;
      install({
        [A]: [
          upstreamDay(
            "2026-11-02",
            [132, 32, 320],
            Object.fromEntries(
              names.map((n) => [nameOf(n), [(33 - n) / 4, 1, 10] as M]),
            ),
          ),
        ],
        [B]: [
          upstreamDay("2026-11-03", [0.25, 1, 10], { "m-32": [0.25, 1, 10] }),
        ],
      });
      const data = await answer();
      const listed = data.dailyByModel ?? [];
      expect(listed).toHaveLength(30);
      expect(listed.map((m) => m.name)).toEqual(names.slice(0, 30).map(nameOf));
      // m-31 (0.5) and m-32 (0.25 + 0.25) are the rest.
      expect(data.otherModels).toEqual({
        count: 2,
        daily: [day("2026-11-02", 0.75, 2, 20), day("2026-11-03", 0.25, 1, 10)],
      });
      expect(data.dailyUnattributed ?? []).toEqual([]);
    });

    it("a model name is cut to 200 characters after summing by the name as reported (T-OC15)", async () => {
      install({
        [A]: [
          upstreamDay("2026-11-02", [1, 1, 10], {
            ["n".repeat(250)]: [1, 1, 10],
          }),
        ],
      });
      const data = await answer();
      expect(data.dailyByModel).toHaveLength(1);
      expect(data.dailyByModel?.[0]?.name).toBe("n".repeat(200));
    });

    it("rows with no model breakdown give an empty dailyByModel and no otherModels names (T-OC15)", async () => {
      withRangeSpend();
      const data = await answer();
      expect(data.dailyByModel).toEqual([]);
      expect(data.otherModels?.count ?? 0).toBe(0);
    });
  });

  it("open access mode is 403 OPERATION_UNAVAILABLE (LT11)", async () => {
    useEnv({ AUTH_ACCESS_MODE: "open" });
    signInAs("admin");
    const { res } = await get();
    await expectError(res, 403, "OPERATION_UNAVAILABLE");
  });

  it("400 BAD_REQUEST for a range over 90 days, no LiteLLM call (Rule 20.8)", async () => {
    signInAs("admin");
    const { res } = await get("?dateFrom=2026-01-01&dateTo=2026-06-01");
    await expectError(res, 400, "BAD_REQUEST");
    expect(state.fake.calls).toHaveLength(0);
  });
});
