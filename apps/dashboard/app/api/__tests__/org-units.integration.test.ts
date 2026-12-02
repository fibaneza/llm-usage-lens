import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAppTeam } from "@/lib/data/access/app-teams";
import { ctxAt, ok } from "@/test/support/access-test-support";
import {
  CALLERS,
  expectData,
  expectError,
  invoke,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import {
  clearTable,
  ensureTestTable,
  loadFixtures,
  makeAccount,
} from "@/test/support/test-support";

import { GET } from "../access/org-units/route";

// Source: Access Control D37 (access pickers list from the account
// registry, not rollups, scoped to what the caller can manage); Access Control
// spec - "Permission matrix" (scopes: a team-scope admin manages its teams, a
// department-scope admin its departments and their teams, internal-admin and
// internal-org-admin everything), "Roles" (internal-auditor reads
// configuration, read-only: allowed to read all), "Enforcement" item 2 (403
// for a caller with no management role; reads set no-store). 401 is covered by
// unauthenticated-routes.integration.test.ts (it discovers every route file).
// Amended 2026-11-17 (management improvements D5, unit M2): `teams[]` also lists
// the created app teams with hasAwsAccount false; a team-scope admin sees one by
// id, a department-scope admin by the stored departmentId; departments still
// come only from the registry (Created app teams; Data Model - Entity: AppTeam).
// seedWorld loads the accounts and no rollups, so every team here is one that
// "has no recent usage". Only `@/auth` is mocked.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

type OrgUnits = {
  teams: {
    id: string;
    name: string;
    departmentId: string;
    hasAwsAccount: boolean;
  }[];
  departments: { id: string; name: string }[];
};

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));
const read = () =>
  invoke(GET, { method: "GET", path: "/api/access/org-units" });

// Registry teams carry hasAwsAccount: true (Access Control - API routes,
// amended 2026-11-17).
const ALL_TEAMS = [
  { id: "team-a", name: "A", departmentId: "dept-eng", hasAwsAccount: true },
  { id: "team-b", name: "B", departmentId: "dept-eng", hasAwsAccount: true },
  { id: "team-c", name: "C", departmentId: "dept-ops", hasAwsAccount: true },
  { id: "team-m", name: "M", departmentId: "dept-ops", hasAwsAccount: true },
];
const ALL_DEPARTMENTS = [
  { id: "dept-eng", name: "Engineering" },
  { id: "dept-ops", name: "Ops" },
];

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  await seedWorld();
});

describe("GET /api/access/org-units", () => {
  it.each(["admin", "orgAdmin", "auditor"] as CallerName[])(
    "%s sees every team and department of the registry, teams with no rollups included, with no-store",
    async (caller) => {
      signInAs(caller);
      const data = await expectData<OrgUnits>(await read());
      expect(byId(data.teams)).toEqual(ALL_TEAMS);
      expect(byId(data.departments)).toEqual(ALL_DEPARTMENTS);
    },
  );

  it("a department-scope admin sees its department and that department's teams only", async () => {
    signInAs("deptAdminEng");
    const data = await expectData<OrgUnits>(await read());
    expect(byId(data.teams)).toEqual(ALL_TEAMS.slice(0, 2));
    expect(data.departments).toEqual([ALL_DEPARTMENTS[0]]);
  });

  it("a team-scope admin sees its team only and no department", async () => {
    signInAs("teamAdminA");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams).toEqual([ALL_TEAMS[0]]);
    expect(data.departments).toEqual([]);
  });

  it.each(["viewerNone", "memberA"] as CallerName[])(
    "%s (no management role or scope) gets 403 FORBIDDEN and no org data",
    async (caller) => {
      signInAs(caller);
      const body = await expectError(await read(), 403, "FORBIDDEN");
      const text = JSON.stringify(body);
      for (const leak of ["team-a", "dept-eng", "Engineering"]) {
        expect(text).not.toContain(leak);
      }
    },
  );

  it("several accounts of one team list the team once; a team moved to another department is listed under the registry's current one", async () => {
    await loadFixtures({
      accounts: [
        makeAccount(5, {
          teamId: "team-a",
          teamName: "A",
          departmentId: "dept-eng",
          departmentName: "Engineering",
        }),
        makeAccount(6, {
          teamId: "team-m",
          teamName: "M",
          departmentId: "dept-eng",
          departmentName: "Engineering",
        }),
      ],
    });
    signInAs("admin");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams.filter((t) => t.id === "team-a")).toHaveLength(1);
    expect(data.departments.filter((d) => d.id === "dept-eng")).toHaveLength(1);
  });

  it("authorization is read per request: a scope granted after the first read shows on the next, with no stale cache", async () => {
    signInAs("viewerNone");
    await expectError(await read(), 403, "FORBIDDEN");
    const { seedAdminScope } =
      await import("@/test/support/matrix-route-support");
    await seedAdminScope(CALLERS.viewerNone.oid, "team", "team-c");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams).toEqual([ALL_TEAMS[2]]);
  });

  it("returns teams and departments sorted by name, not by id or registry order (D37, 4R.4 review B4)", async () => {
    await loadFixtures({
      accounts: [
        makeAccount(7, {
          teamId: "team-z",
          teamName: "0 First",
          departmentId: "dept-zz",
          departmentName: "Aardvark",
        }),
      ],
    });
    signInAs("admin");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams.map((t) => t.name)).toEqual([
      "0 First",
      "A",
      "B",
      "C",
      "M",
    ]);
    expect(data.departments.map((d) => d.name)).toEqual([
      "Aardvark",
      "Engineering",
      "Ops",
    ]);
  });
});

describe("GET /api/access/org-units - created app teams (M2; Created app teams)", () => {
  async function seedCreated(name: string, departmentId: string) {
    const departmentName = departmentId === "dept-eng" ? "Engineering" : "Ops";
    return ok(
      await createAppTeam(
        { name, departmentId, departmentName },
        ctxAt(undefined, `req-seed-${name}`),
      ),
    );
  }
  const row = (t: { teamId: string; name: string; departmentId: string }) => ({
    id: t.teamId,
    name: t.name,
    departmentId: t.departmentId,
    hasAwsAccount: false,
  });

  it.each(["admin", "orgAdmin", "auditor"] as CallerName[])(
    "%s sees a created team listed with hasAwsAccount false beside the registry teams, which stay true",
    async (caller) => {
      const guild = await seedCreated("Platform Guild", "dept-eng");
      signInAs(caller);
      const data = await expectData<OrgUnits>(await read());
      expect(byId(data.teams)).toEqual(byId([...ALL_TEAMS, row(guild)]));
      expect(byId(data.departments)).toEqual(ALL_DEPARTMENTS);
    },
  );

  it("a team-scope admin sees a created team its scope covers, and not another created team", async () => {
    const mine = await seedCreated("Mine", "dept-ops");
    const other = await seedCreated("Other", "dept-ops");
    const { seedAdminScope } =
      await import("@/test/support/matrix-route-support");
    await seedAdminScope(CALLERS.viewerNone.oid, "team", mine.teamId);
    signInAs("viewerNone");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams).toEqual([row(mine)]);
    expect(JSON.stringify(data)).not.toContain(other.teamId);
    expect(data.departments).toEqual([]);
  });

  it("a department-scope admin sees the created teams of its department by the stored departmentId, and none of another department (leak test)", async () => {
    const eng = await seedCreated("Eng Guild", "dept-eng");
    const ops = await seedCreated("Ops Guild", "dept-ops");
    signInAs("deptAdminEng");
    const data = await expectData<OrgUnits>(await read());
    expect(byId(data.teams)).toEqual(
      byId([...ALL_TEAMS.slice(0, 2), row(eng)]),
    );
    expect(JSON.stringify(data)).not.toContain(ops.teamId);
    expect(JSON.stringify(data)).not.toContain("Ops Guild");
    expect(data.departments).toEqual([ALL_DEPARTMENTS[0]]);
  });

  it("a team-scope admin of a registry team sees no created team", async () => {
    const guild = await seedCreated("Platform Guild", "dept-eng");
    signInAs("teamAdminA");
    const data = await expectData<OrgUnits>(await read());
    expect(data.teams).toEqual([ALL_TEAMS[0]]);
    expect(JSON.stringify(data)).not.toContain(guild.teamId);
  });

  // Rewritten for unit DP1 (Data Model - Departments, DP-D1): the old title said
  // departments come only from the registry; they now also come from created
  // teams. The assertion stands: a created team in a department the registry
  // already holds adds no second department.
  it("a created team in a registry department adds no second department", async () => {
    await seedCreated("Guild", "dept-eng");
    signInAs("admin");
    const data = await expectData<OrgUnits>(await read());
    expect(byId(data.departments)).toEqual(ALL_DEPARTMENTS);
  });
});

// Source: docs/specs/2026-05-15-data-model.md - "Departments (unit DP1,
// 2026-12-02)", DP-D1: the department list is the distinct departmentId of the
// account registry and of the created teams; unit DP1 adds the created teams'
// departments "under today's scope rule" (global roles see all; a department
// scope sees its departments; a team scope sees no department). Access Control
// - "Name a new department", T-DP1.
describe("GET /api/access/org-units - departments of created teams (DP-D1, T-DP1)", () => {
  const LAB = { id: "dept-lab", name: "Lab" };
  const seedLab = async (name: string) =>
    ok(
      await createAppTeam(
        { name, departmentId: LAB.id, departmentName: LAB.name },
        ctxAt(undefined, `req-seed-${name}`),
      ),
    );

  it.each(["admin", "orgAdmin", "auditor"] as CallerName[])(
    "%s sees a department that only created teams hold, once, beside the registry's",
    async (caller) => {
      await seedLab("Lab One");
      await seedLab("Lab Two");
      signInAs(caller);
      const data = await expectData<OrgUnits>(await read());
      expect(byId(data.departments)).toEqual(byId([...ALL_DEPARTMENTS, LAB]));
      expect(data.teams.filter((t) => t.departmentId === LAB.id)).toHaveLength(
        2,
      );
    },
  );

  it("a department-scope admin sees that department when its scope names it, and no other created team's department", async () => {
    const { seedAdminScope } =
      await import("@/test/support/matrix-route-support");
    await seedLab("Lab One");
    await seedAdminScope(CALLERS.viewerNone.oid, "department", LAB.id);
    signInAs("viewerNone");
    const data = await expectData<OrgUnits>(await read());
    expect(data.departments).toEqual([LAB]);
    expect(data.teams.map((t) => t.name)).toEqual(["Lab One"]);

    signInAs("deptAdminEng");
    const eng = await expectData<OrgUnits>(await read());
    expect(eng.departments).toEqual([ALL_DEPARTMENTS[0]]);
    expect(JSON.stringify(eng)).not.toContain("Lab");
  });

  it("a team-scope admin of the created team sees the team and no department (as for a registry team)", async () => {
    const { seedAdminScope } =
      await import("@/test/support/matrix-route-support");
    const lab = await seedLab("Lab One");
    await seedAdminScope(CALLERS.viewerNone.oid, "team", lab.teamId);
    signInAs("viewerNone");
    const data = await expectData<OrgUnits>(await read());
    expect(data.departments).toEqual([]);
    expect(data.teams.map((t) => t.id)).toEqual([lab.teamId]);
  });

  it("departments are sorted by name with the created teams' included", async () => {
    await seedLab("Lab One");
    signInAs("admin");
    const data = await expectData<OrgUnits>(await read());
    expect(data.departments.map((d) => d.name)).toEqual([
      "Engineering",
      "Lab",
      "Ops",
    ]);
  });
});
