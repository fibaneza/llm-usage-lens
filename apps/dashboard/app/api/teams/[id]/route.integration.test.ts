import { AppTeamSchema } from "@llm-usage-lens/shared";
import type { AppTeam } from "@llm-usage-lens/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createPendingItem } from "@/lib/data/access/pending";
import { putTeamLink } from "@/lib/data/litellm/team-links";
import { resetDeniedAudit } from "@/lib/data/access/audit";
import {
  createAppTeam,
  getAppTeam,
  hasAppTeamName,
  listAppTeams,
  updateAppTeam,
} from "@/lib/data/access/app-teams";
import { findTeamInScope } from "@/lib/manage/team-scope";
import { resetFakeCache, revalidatedTags } from "@/test/fakes/next-cache-fake";
import {
  CALLERS,
  auditToday,
  deniedToday,
  expectData,
  expectError,
  invoke,
  nonAuditItems,
  PEOPLE,
  seedAdminScope,
  seedCtx,
  seedMember,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import { ok } from "@/test/support/access-test-support";
import { reserveDepartmentId } from "@/test/support/reserved-department-support";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { GET as getOrgUnits } from "../../access/org-units/route";
import { GET as getMembers, POST as postMember } from "./members/route";
import { DELETE, PATCH } from "./route";

// Source: docs/specs/2026-11-10-access-control.md - "Edit a created team"
// (unit TP1) and the Permission matrix row "Edit a created team": internal-admin
// and internal-org-admin edit the name and the department of a CREATED team
// (user, Q-R3-2); leads, auditors and members get 403 before parsing with one
// `denied` record; body { name, departmentId, version }; stale version 409;
// a name another team has is the creation route's error; a registry team 400
// "Edited in Settings -> AWS accounts"; unknown team 404; the write records
// `appteam.update` and refreshes the team directory. Design System - "Team
// page, round 3", T-TP2..T-TP5. The cross-cutting 401 / 403-before-parsing /
// 400 shape / no-store / denied-audit contract is asserted once by
// route-contract.integration.test.ts (registry entry "PATCH teams/[id]/route.ts",
// Rule 60.23); this file keeps the route-specific cases and the complete role
// matrix (security). Only `@/auth` is mocked; the cache is the in-memory fake.
//
// No out-of-scope 404 case for the permitted roles: internal-admin and
// internal-org-admin are global matrix writers (lib/auth/write-policy.ts
// isMatrixWriter), so every created team is in their scope; the 404 of this
// route is the unknown team. Leads never reach the target lookup (403 first).
//
// Planned guards: PATCH in app/api/teams/[id]/route.ts - the `permit` callback
// (isMatrixWriter, lib/auth/write-policy.ts:50) for 403 before parsing and the
// denied record; parseJsonBody + UpdateAppTeamInputSchema for 400; the registry
// check against getAllAccountsCached for "Edited in Settings"; updateAppTeam in
// lib/data/access/app-teams.ts for 404 / 409 and the audit record.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});

const PATTERN = "/api/teams/[id]";
const REGISTRY_MESSAGE = "Edited in Settings → AWS accounts";
const TAKEN_MESSAGE = "A team with this name already exists";
const MISSING_APP_TEAM = "appteam-00000000-0000-4000-8000-0000000000ff";

let team: AppTeam;

const patch = (id: string, body: unknown) =>
  invoke(PATCH, {
    method: "PATCH",
    path: `/api/teams/${encodeURIComponent(id)}`,
    params: { id },
    body,
  });
const orgUnits = () =>
  invoke(getOrgUnits, { method: "GET", path: "/api/access/org-units" });

const change = (over: Record<string, unknown> = {}) => ({
  name: "Renamed Guild",
  departmentId: "dept-ops",
  version: 1,
  ...over,
});

async function seedTeam(name = "Platform Guild", departmentId = "dept-eng") {
  return ok(
    await createAppTeam(
      {
        name,
        departmentId,
        departmentName: departmentId === "dept-eng" ? "Engineering" : "Ops",
      },
      seedCtx(),
    ),
  );
}

beforeAll(ensureTestTable);
beforeEach(async () => {
  resetFakeCache();
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  team = await seedTeam();
  signInAs("admin");
});

describe("PATCH /api/teams/[id] - who may edit (Edit a created team; T-TP2, user Q-R3-2)", () => {
  it.each(["admin", "orgAdmin"] as CallerName[])(
    "%s gets 200 with the updated AppTeam: new name and department, version + 1",
    async (caller) => {
      signInAs(caller);
      const updated = AppTeamSchema.parse(
        await expectData(await patch(team.teamId, change())),
      );
      expect(updated).toMatchObject({
        teamId: team.teamId,
        name: "Renamed Guild",
        departmentId: "dept-ops",
        departmentName: "Ops",
        createdBy: team.createdBy,
        createdAt: team.createdAt,
        version: 2,
      });
      expect(await getAppTeam(team.teamId)).toEqual(updated);
      expect(await deniedToday()).toEqual([]);
    },
  );

  // Complete role matrix (security). Each refusal is 403 before parsing (an
  // unparsable and an invalid body both get 403, never 400), writes nothing and
  // leaves exactly one `denied` record naming the fixed route pattern. The lead
  // cases include a lead of this very team and of its department. The denied
  // record is suppressed per actor and action within one minute (Access Control
  // - audit log, T22 "per-minute suppression"), so the window is reset before
  // each body to prove one record per refusal.
  it.each([
    "auditor",
    "teamAdminA",
    "deptAdminEng",
    "viewerNone",
    "memberA",
  ] as CallerName[])(
    "%s gets 403 FORBIDDEN before parsing, one denied record per request, nothing written",
    async (caller) => {
      await seedAdminScope(CALLERS.teamAdminA.oid, "team", team.teamId);
      signInAs(caller);
      const stored = await nonAuditItems();
      for (const body of ["{not json", { name: "", version: "x" }, change()]) {
        resetDeniedAudit();
        const before = (await deniedToday()).length;
        await expectError(await patch(team.teamId, body), 403, "FORBIDDEN");
        const denied = await deniedToday();
        expect(denied).toHaveLength(before + 1);
        expect(denied.at(-1)).toMatchObject({
          action: "appteam.update",
          result: "denied",
          category: "security",
          code: "FORBIDDEN",
          actor: CALLERS[caller].oid,
          route: { method: "PATCH", pattern: PATTERN },
        });
      }
      expect(await nonAuditItems()).toEqual(stored);
      expect(await getAppTeam(team.teamId)).toEqual(team);
      expect(
        (await auditToday()).filter(
          (r) => r.action === "appteam.update" && r.result === "success",
        ),
      ).toEqual([]);
    },
  );
});

describe("PATCH /api/teams/[id] - body is validated (Edit a created team; Rule 10.3)", () => {
  it.each([
    ["a whitespace-only name", change({ name: "   " })],
    ["an 81 character name", change({ name: "x".repeat(81) })],
    ["a missing department", { name: "Guild", version: 1 }],
    ["a missing version", { name: "Guild", departmentId: "dept-ops" }],
    ["a fractional version", change({ version: 1.5 })],
    ["a body teamId (the id is the path's)", change({ teamId: "team-a" })],
  ])("%s is 400 and writes nothing", async (_label, body) => {
    const stored = await nonAuditItems();
    await expectError(await patch(team.teamId, body), 400, "BAD_REQUEST");
    expect(await nonAuditItems()).toEqual(stored);
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });

  it("an unknown department is 400 like POST /api/teams and writes nothing", async () => {
    const stored = await nonAuditItems();
    await expectError(
      await patch(team.teamId, change({ departmentId: "dept-nowhere" })),
      400,
      "BAD_REQUEST",
    );
    expect(await nonAuditItems()).toEqual(stored);
  });

  it("an 80 character name after trimming is accepted and stored trimmed", async () => {
    const updated = await expectData<AppTeam>(
      await patch(team.teamId, change({ name: ` ${"x".repeat(80)} ` })),
    );
    expect(updated.name).toBe("x".repeat(80));
  });

  it("an id over 128 characters is 400", async () => {
    await expectError(
      await patch("x".repeat(129), change()),
      400,
      "BAD_REQUEST",
    );
  });
});

describe("PATCH /api/teams/[id] - conflicts and targets (T-TP3)", () => {
  it("a stale version is 409 CONFLICT and writes nothing", async () => {
    await expectData(await patch(team.teamId, change()));
    const stored = await nonAuditItems();
    const auditBefore = (await auditToday()).length;
    resetFakeCache();
    await expectError(
      await patch(team.teamId, change({ name: "Third Name" })),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(stored);
    expect((await auditToday()).length).toBe(auditBefore);
    expect(revalidatedTags).toEqual([]);
  });

  it.each([
    [
      "another created team's name, other case and padding",
      "  PLATFORM guild ",
    ],
  ])("%s is 409 CONFLICT and writes nothing", async (_l, name) => {
    const mine = await seedTeam("Mine");
    const stored = await nonAuditItems();
    await expectError(
      await patch(mine.teamId, change({ name })),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(stored);
    expect(await hasAppTeamName("mine")).toBe(true);
  });

  it("another created team's name is 409 CONFLICT with the duplicate-name message, not the stale-version text (T-TP3)", async () => {
    const mine = await seedTeam("Mine");
    const res = await expectError(
      await patch(mine.teamId, change({ name: team.name, version: 1 })),
      409,
      "CONFLICT",
    );
    expect(res.error.message).toBe(TAKEN_MESSAGE);
  });

  it.each([
    ["a registry team's name (team-a is 'A'), lower-cased and padded", " a "],
    ["a registry team's name (team-m is 'M')", "M"],
  ])(
    "%s is the creation route's 409 CONFLICT and writes nothing",
    async (_l, name) => {
      const stored = await nonAuditItems();
      const res = await expectError(
        await patch(team.teamId, change({ name })),
        409,
        "CONFLICT",
      );
      expect(res.error.message).toBe(TAKEN_MESSAGE);
      expect(await nonAuditItems()).toEqual(stored);
      expect(await listAppTeams()).toEqual([team]);
    },
  );

  it("renaming to its own current name while changing the department works", async () => {
    const updated = await expectData<AppTeam>(
      await patch(team.teamId, change({ name: team.name })),
    );
    expect(updated).toMatchObject({
      name: team.name,
      departmentId: "dept-ops",
      departmentName: "Ops",
      version: 2,
    });
    expect(await hasAppTeamName(team.name)).toBe(true);
  });

  it("a registry team (from an AWS account) is 400 with the Settings message and writes nothing", async () => {
    const stored = await nonAuditItems();
    const res = await expectError(
      await patch("team-a", change({ name: "Free Name" })),
      400,
      "BAD_REQUEST",
    );
    expect(res.error.message).toBe(REGISTRY_MESSAGE);
    expect(await nonAuditItems()).toEqual(stored);
  });

  it("an unknown team id is 404 NOT_FOUND and writes nothing", async () => {
    const stored = await nonAuditItems();
    for (const id of [MISSING_APP_TEAM, "no-such-thing"]) {
      const res = await expectError(
        await patch(id, change()),
        404,
        "NOT_FOUND",
      );
      expect(res.error.message).toBe("Not found");
      expect(JSON.stringify(res)).not.toContain(id);
    }
    expect(await nonAuditItems()).toEqual(stored);
  });
});

describe("PATCH /api/teams/[id] - audit, name claim and directory refresh (T-TP4)", () => {
  it("writes exactly one appteam.update record with the old and new name and department", async () => {
    await expectData(await patch(team.teamId, change()));
    const records = (await auditToday()).filter(
      (r) => r.action === "appteam.update",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "appteam.update",
      result: "success",
      category: "change",
      actor: CALLERS.admin.oid,
      target: { type: "team", id: team.teamId },
      teamId: team.teamId,
      before: { name: "Platform Guild", departmentId: "dept-eng" },
      after: { name: "Renamed Guild", departmentId: "dept-ops" },
    });
    expect(await deniedToday()).toEqual([]);
  });

  it("frees the old name and reserves the new one", async () => {
    await expectData(await patch(team.teamId, change()));
    expect(await hasAppTeamName("Platform Guild")).toBe(false);
    expect(await hasAppTeamName("renamed guild")).toBe(true);
    const other = await seedTeam("Platform Guild", "dept-ops");
    await expectError(
      await patch(other.teamId, change({ name: "RENAMED guild" })),
      409,
      "CONFLICT",
    );
  });

  it("revalidates the app-teams tag so the team directory shows the new name and department", async () => {
    const read = async () =>
      (
        await expectData<{
          teams: { id: string; name: string; departmentId: string }[];
        }>(await orgUnits())
      ).teams.find((t) => t.id === team.teamId);
    // Prime the cached directory so a missing refresh would serve the old row.
    expect(await read()).toMatchObject({
      name: "Platform Guild",
      departmentId: "dept-eng",
    });

    await expectData(await patch(team.teamId, change()));

    expect(revalidatedTags).toContain("app-teams");
    expect(await read()).toMatchObject({
      name: "Renamed Guild",
      departmentId: "dept-ops",
    });
  });
});

describe("PATCH /api/teams/[id] - a move changes department scope from the next request (T-TP5)", () => {
  const teamsFor = async (caller: CallerName) => {
    signInAs(caller);
    const res = await orgUnits();
    return (await expectData<{ teams: { id: string }[] }>(res)).teams.map(
      (t) => t.id,
    );
  };

  it("a lead of the old department loses the team and a lead of the new one gains it", async () => {
    // deptAdminEng leads dept-eng (the seeded world); viewerNone leads dept-ops.
    await seedAdminScope(CALLERS.viewerNone.oid, "department", "dept-ops");
    expect(await teamsFor("deptAdminEng")).toContain(team.teamId);
    expect(await teamsFor("viewerNone")).not.toContain(team.teamId);

    signInAs("admin");
    await expectData(await patch(team.teamId, change()));

    expect(await teamsFor("deptAdminEng")).not.toContain(team.teamId);
    expect(await teamsFor("viewerNone")).toContain(team.teamId);
  });
});

// Rule 60.10 "authorization data is never cached"; Access Control - Edit a
// created team (T-TP5). A created team's department decides a lead's scope, so
// it is read per request. These cases move the team with updateAppTeam
// directly (no revalidateTag) while the fake cache still holds the old
// directory entry, as another server instance would for up to an hour.
// Guards planned: lib/api/org-lookup.ts findTeam and lib/manage/team-scope.ts
// findTeamInScope read the team's department from the table, not from
// getAppTeamsCached (lib/api/team-directory.ts:24).
describe("a move changes department scope without a cache refresh (T-TP5, Rule 60.10)", () => {
  const engScope = {
    teamScopes: new Set<string>(),
    departmentScopes: new Set(["dept-eng"]),
  };
  const opsScope = {
    teamScopes: new Set<string>(),
    departmentScopes: new Set(["dept-ops"]),
  };
  const members = (caller: CallerName, id: string) => {
    signInAs(caller);
    return invoke(getMembers, {
      method: "GET",
      path: `/api/teams/${id}/members`,
      params: { id },
    });
  };
  const add = (caller: CallerName, id: string) => {
    signInAs(caller);
    return invoke(postMember, {
      method: "POST",
      path: `/api/teams/${id}/members`,
      params: { id },
      body: { oid: PEOPLE.alice.oid },
    });
  };

  async function primeThenMoveBehindTheCache() {
    await seedAdminScope(CALLERS.viewerNone.oid, "department", "dept-ops");
    // Prime the cached directory with the old department.
    expect(await findTeamInScope(team.teamId, false, engScope)).not.toBeNull();
    ok(
      await updateAppTeam(
        team.teamId,
        {
          name: team.name,
          departmentId: "dept-ops",
          departmentName: "Ops",
          version: team.version,
        },
        seedCtx(),
      ),
    );
    expect(revalidatedTags).toEqual([]);
  }

  it("the team page read no longer finds the team for the old department and finds it for the new one", async () => {
    await primeThenMoveBehindTheCache();
    expect(await findTeamInScope(team.teamId, false, engScope)).toBeNull();
    expect(await findTeamInScope(team.teamId, false, opsScope)).toMatchObject({
      teamId: team.teamId,
      departmentId: "dept-ops",
    });
  });

  it("the old department's lead is refused a member write and a member read; the new department's lead is allowed", async () => {
    await primeThenMoveBehindTheCache();
    const refused = await add("deptAdminEng", team.teamId);
    expect([403, 404]).toContain(refused.status);
    expect((await members("deptAdminEng", team.teamId)).status).toBe(404);
    expect((await members("viewerNone", team.teamId)).status).toBe(200);
    expect((await add("viewerNone", team.teamId)).status).toBe(201);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Delete a created team"
// (unit TD1, user Q-R4-2) and the Permission matrix row "Delete a created team,
// only an empty one": DELETE /api/teams/[id], body { version };
// internal-admin and internal-org-admin only (`matrixWrite`), 403 before
// parsing with one `denied` record (action `appteam.delete`, agent decision
// 2026-12-01); a team from an AWS account answers as the edit route does (400
// "Edited in Settings -> AWS accounts"); unknown team 404; stale version 409;
// a team with a member, pending invite, team admin or LiteLLM team link is
// 409 TEAM_NOT_EMPTY and the message names what is left. T-TD1, T-TD2. The
// cross-cutting contract (401, 403 before parsing, 400 shape, no-store, denied
// audit) is the registry entry "DELETE teams/[id]/route.ts" (Rule 60.23); this
// block keeps the route-specific cases and the complete role table (security).
// Guards planned: DELETE in app/api/teams/[id]/route.ts and deleteAppTeam in
// lib/data/access/app-teams.ts.
const del = (id: string, body: unknown) =>
  invoke(DELETE, {
    method: "DELETE",
    path: `/api/teams/${encodeURIComponent(id)}`,
    params: { id },
    body,
  });
const gone = (t: AppTeam) => ({ version: t.version });

describe("DELETE /api/teams/[id] - who may delete (Delete a created team; T-TD1, Q-R4-2)", () => {
  it.each(["admin", "orgAdmin"] as CallerName[])(
    "%s deletes an empty created team: 200, team and name reservation gone, no denied record",
    async (caller) => {
      signInAs(caller);
      await expectData(await del(team.teamId, gone(team)));
      expect(await getAppTeam(team.teamId)).toBeNull();
      expect(await hasAppTeamName(team.name)).toBe(false);
      expect(await listAppTeams()).toEqual([]);
      expect(await deniedToday()).toEqual([]);
    },
  );

  // Complete role matrix (security): 403 before parsing, one denied record
  // naming appteam.delete, nothing written.
  it.each([
    "auditor",
    "teamAdminA",
    "deptAdminEng",
    "viewerNone",
    "memberA",
  ] as CallerName[])(
    "%s gets 403 FORBIDDEN before parsing, one denied record, nothing written",
    async (caller) => {
      signInAs(caller);
      const stored = await nonAuditItems();
      for (const body of ["{not json", { version: "x" }, gone(team)]) {
        resetDeniedAudit();
        const before = (await deniedToday()).length;
        await expectError(await del(team.teamId, body), 403, "FORBIDDEN");
        const denied = await deniedToday();
        expect(denied).toHaveLength(before + 1);
        expect(denied.at(-1)).toMatchObject({
          action: "appteam.delete",
          result: "denied",
          category: "security",
          code: "FORBIDDEN",
          actor: CALLERS[caller].oid,
          route: { method: "DELETE", pattern: PATTERN },
        });
      }
      expect(await nonAuditItems()).toEqual(stored);
      expect(await getAppTeam(team.teamId)).toEqual(team);
    },
  );
});

describe("DELETE /api/teams/[id] - targets and versions (T-TD1)", () => {
  it("a team from an AWS account is 400 with the Settings message and writes nothing", async () => {
    const stored = await nonAuditItems();
    const res = await expectError(
      await del("team-a", { version: 1 }),
      400,
      "BAD_REQUEST",
    );
    expect(res.error.message).toBe(REGISTRY_MESSAGE);
    expect(await nonAuditItems()).toEqual(stored);
  });

  it("an unknown team id is 404 NOT_FOUND, echoes no id and writes nothing", async () => {
    const stored = await nonAuditItems();
    for (const id of [MISSING_APP_TEAM, "no-such-thing"]) {
      const res = await expectError(
        await del(id, { version: 1 }),
        404,
        "NOT_FOUND",
      );
      expect(res.error.message).toBe("Not found");
      expect(JSON.stringify(res)).not.toContain(id);
    }
    expect(await nonAuditItems()).toEqual(stored);
  });

  it("a stale version is 409 CONFLICT and the team stays", async () => {
    await expectData(await patch(team.teamId, change()));
    const stored = await nonAuditItems();
    resetFakeCache();
    await expectError(await del(team.teamId, { version: 1 }), 409, "CONFLICT");
    expect(await nonAuditItems()).toEqual(stored);
    expect((await getAppTeam(team.teamId))?.version).toBe(2);
  });

  it.each([
    ["a missing version", {}],
    ["a fractional version", { version: 1.5 }],
  ])("%s is 400 and the team stays", async (_l, body) => {
    await expectError(await del(team.teamId, body), 400, "BAD_REQUEST");
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });
});

describe("DELETE /api/teams/[id] - only an empty team (T-TD2)", () => {
  it("a team with members and a pending invite is 409 TEAM_NOT_EMPTY, the message names the counts, nothing is removed", async () => {
    await seedMember(PEOPLE.alice.oid, team.teamId);
    await seedMember(PEOPLE.bob.oid, team.teamId);
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "new@company.com",
          teamId: team.teamId,
        },
        seedCtx(),
      ),
    );
    const stored = await nonAuditItems();
    const res = await expectError(
      await del(team.teamId, gone(team)),
      409,
      "TEAM_NOT_EMPTY",
    );
    expect(res.error.message).toContain("2 members");
    expect(res.error.message).toContain("1 pending invite");
    expect(await nonAuditItems()).toEqual(stored);
    expect(await getAppTeam(team.teamId)).toEqual(team);
    expect(
      (await auditToday()).filter((r) => r.action === "appteam.delete"),
    ).toEqual([]);
  });

  it("a team with a team admin is 409 TEAM_NOT_EMPTY", async () => {
    await seedAdminScope(PEOPLE.alice.oid, "team", team.teamId);
    await expectError(
      await del(team.teamId, gone(team)),
      409,
      "TEAM_NOT_EMPTY",
    );
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });

  it("a team with a LiteLLM team link is 409 TEAM_NOT_EMPTY", async () => {
    ok(
      await putTeamLink(
        { teamId: team.teamId, litellmTeamId: "ll-team-1", version: null },
        seedCtx(),
      ),
    );
    await expectError(
      await del(team.teamId, gone(team)),
      409,
      "TEAM_NOT_EMPTY",
    );
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });

  it("an empty team is deleted: one appteam.delete record with the old name and department, the directory is refreshed, the name is free", async () => {
    await expectData(await del(team.teamId, gone(team)));
    const records = (await auditToday()).filter(
      (r) => r.action === "appteam.delete",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      result: "success",
      category: "change",
      actor: CALLERS.admin.oid,
      target: { type: "team", id: team.teamId },
      teamId: team.teamId,
      before: { name: "Platform Guild", departmentId: "dept-eng" },
    });
    expect(revalidatedTags).toContain("app-teams");
    const again = await seedTeam("Platform Guild");
    expect(again.teamId).not.toBe(team.teamId);
  });
});

// Source: docs/specs/2026-05-15-data-model.md - "Departments (unit DP1,
// 2026-12-02)" (DP-D1..DP-D3) and docs/specs/2026-11-10-access-control.md -
// "Name a new department" (DP-D5 who, DP-D6 audit, T-DP-T1..T3, T-DP5, T-DP9):
// PATCH takes exactly one of departmentId and departmentName; a new department
// is made by the move, under the route's own role check (`403` before parsing
// stays with the route-contract suite; the role table for the new body is
// here). Guards planned: the `permit` callback of PATCH in
// app/api/teams/[id]/route.ts; departmentIdFor in
// lib/data/access/department-id.ts; UpdateAppTeamInputSchema in packages/shared.
describe("PATCH /api/teams/[id] - a new department by name (T-DP5, DP-D2)", () => {
  const moveTo = (
    departmentName: string,
    over: Record<string, unknown> = {},
  ) => ({
    name: "Renamed Guild",
    departmentName,
    version: 1,
    ...over,
  });
  type OrgUnitsBody = {
    teams: { id: string; departmentId: string }[];
    departments: { id: string; name: string }[];
  };
  const orgData = async () => expectData<OrgUnitsBody>(await orgUnits());

  it.each(["admin", "orgAdmin"] as CallerName[])(
    "%s: the team moves to the new department and the version rule holds (T-DP5)",
    async (caller) => {
      signInAs(caller);
      const moved = AppTeamSchema.parse(
        await expectData(await patch(team.teamId, moveTo(" Research  Lab "))),
      );
      expect(moved).toMatchObject({
        teamId: team.teamId,
        departmentId: "dept-research-lab",
        departmentName: "Research  Lab",
        version: 2,
      });
      expect(await getAppTeam(team.teamId)).toEqual(moved);
      const data = await orgData();
      expect(data.departments).toContainEqual({
        id: "dept-research-lab",
        name: "Research  Lab",
      });
      expect(data.teams.find((t) => t.id === team.teamId)?.departmentId).toBe(
        "dept-research-lab",
      );
      // The version moved on: the same body again is stale.
      await expectError(
        await patch(team.teamId, moveTo("Research Lab")),
        409,
        "CONFLICT",
      );
    },
  );

  it("a stale version is 409, writes nothing and makes no department", async () => {
    await expectData(await patch(team.teamId, change()));
    const stored = await nonAuditItems();
    const auditBefore = (await auditToday()).length;
    await expectError(
      await patch(team.teamId, moveTo("Research Lab", { version: 1 })),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(stored);
    expect((await auditToday()).length).toBe(auditBefore);
    expect((await orgData()).departments.map((d) => d.name)).not.toContain(
      "Research Lab",
    );
  });

  it("a name that matches an existing department (other case, in either list) gives its id and its name", async () => {
    const other = await seedTeam("Other Guild", "dept-ops");
    await expectData(
      await patch(
        other.teamId,
        moveTo("Research Lab", { name: "Other Guild" }),
      ),
    );
    const moved = await expectData<AppTeam>(
      await patch(team.teamId, moveTo(" OPS ")),
    );
    expect(moved).toMatchObject({
      departmentId: "dept-ops",
      departmentName: "Ops",
    });
    const lab = await expectData<AppTeam>(
      await patch(moved.teamId, moveTo("RESEARCH   LAB", { version: 2 })),
    );
    expect(lab).toMatchObject({
      departmentId: "dept-research-lab",
      departmentName: "Research Lab",
    });
  });

  it.each([
    ["both", change({ departmentName: "Research Lab" })],
    ["neither", { name: "Renamed Guild", version: 1 }],
  ])(
    "%s is 400 and nothing is written (T-DP3, DP-D2)",
    async (_label, body) => {
      const stored = await nonAuditItems();
      await expectError(await patch(team.teamId, body), 400, "BAD_REQUEST");
      expect(await nonAuditItems()).toEqual(stored);
      expect(await getAppTeam(team.teamId)).toEqual(team);
    },
  );

  it("a department name with no letter or digit is 400 with the department message, writes nothing, no fallback id (DP-D2, T-DP6)", async () => {
    const stored = await nonAuditItems();
    const res = await expectError(
      await patch(team.teamId, moveTo("!!!")),
      400,
      "BAD_REQUEST",
    );
    expect(res.error.message).toBe(
      "Department name must contain a letter or digit",
    );
    expect(await nonAuditItems()).toEqual(stored);
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });

  it("a team name that another team has is still 409 and makes no department (name rules unchanged)", async () => {
    const mine = await seedTeam("Mine");
    const stored = await nonAuditItems();
    await expectError(
      await patch(mine.teamId, moveTo("Research Lab", { name: team.name })),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(stored);
  });

  it.each([
    "teamAdminA",
    "deptAdminEng",
    "auditor",
    "viewerNone",
    "memberA",
  ] as CallerName[])(
    "%s with a valid new-department body gets 403 FORBIDDEN, nothing is written, no department appears (T-DP-T2)",
    async (caller) => {
      signInAs(caller);
      const stored = await nonAuditItems();
      await expectError(
        await patch(team.teamId, moveTo("Research Lab")),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(stored);
      expect(await getAppTeam(team.teamId)).toEqual(team);
      signInAs("admin");
      expect((await orgData()).departments.map((d) => d.name)).not.toContain(
        "Research Lab",
      );
    },
  );

  it("the audit record carries departmentCreated, the id and the name when new, and nothing new when the department existed (DP-D6, T-DP9)", async () => {
    await expectData(await patch(team.teamId, moveTo("Research Lab")));
    const created = (await auditToday()).filter(
      (r) => r.action === "appteam.update",
    );
    expect(created).toHaveLength(1);
    expect(created[0]?.after).toMatchObject({
      name: "Renamed Guild",
      departmentId: "dept-research-lab",
      departmentCreated: true,
      departmentName: "Research Lab",
    });
    expect(Object.keys(created[0]?.after ?? {}).sort()).toEqual([
      "departmentCreated",
      "departmentId",
      "departmentName",
      "name",
    ]);
    expect(created[0]?.before).toMatchObject({
      name: "Platform Guild",
      departmentId: "dept-eng",
    });

    await expectData(await patch(team.teamId, moveTo("ops", { version: 2 })));
    const updates = (await auditToday()).filter(
      (r) => r.action === "appteam.update",
    );
    expect(updates).toHaveLength(2);
    const existing = updates.find(
      (r) =>
        (r.after as { departmentId?: string })?.departmentId === "dept-ops",
    );
    expect(Object.keys(existing?.after ?? {}).sort()).toEqual([
      "departmentId",
      "name",
    ]);
  });

  it("a move to a reserved department id gets another id: the old scope holder cannot manage the team (DP-D3, T-DP7)", async () => {
    await reserveDepartmentId("adminScope", "dept-x", CALLERS.viewerNone.oid);
    const moved = await expectData<AppTeam>(
      await patch(team.teamId, moveTo("X")),
    );
    expect(moved.departmentId).toBe("dept-x-2");
    signInAs("viewerNone");
    const data = await orgData();
    expect(data.teams.map((t) => t.id)).not.toContain(team.teamId);
  });
});
