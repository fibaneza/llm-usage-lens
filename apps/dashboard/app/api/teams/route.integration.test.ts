import { AppTeamSchema } from "@llm-usage-lens/shared";
import type { AppTeam } from "@llm-usage-lens/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetDeniedAudit } from "@/lib/data/access/audit";
import {
  createAppTeam,
  getAppTeam,
  hasAppTeamName,
  listAppTeams,
} from "@/lib/data/access/app-teams";
import { resetFakeCache, revalidatedTags } from "@/test/fakes/next-cache-fake";
import { rollups } from "@/test/fixtures/scope-fixtures";
import { ok } from "@/test/support/access-test-support";
import {
  CALLERS,
  PEOPLE,
  accounts,
  affiliationOf,
  auditToday,
  deniedToday,
  expectData,
  expectError,
  invoke,
  nonAuditItems,
  seedCtx,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import {
  reserveDepartmentId,
  type ReservedSource,
} from "@/test/support/reserved-department-support";
import {
  clearTable,
  ensureTestTable,
  loadFixtures,
  makeAccount,
} from "@/test/support/test-support";

import { GET as getOrgUnits } from "../access/org-units/route";
import { GET as getMembers, POST as postMember } from "./[id]/members/route";
import { GET, POST } from "./route";

// Source: docs/specs/2026-11-10-access-control.md - "Created app teams" (who
// may create: internal-admin and internal-org-admin, everyone else 403 before
// parsing; body { name, departmentId }; name 1-80 after trimming, unique
// case-insensitively among created teams and registry names, 409; department
// must exist in the registry, 400; the id is generated on the server,
// `appteam-<uuid v4>`, never from the body; create + `appteam.create` audit
// record; the route revalidates the team-list tag), threat T-MI3; Data Model
// spec - "Entity: AppTeam" (a created team has no DailyRollup: no Bedrock row,
// never $0); App Teams spec - "Teams without an AWS account". The cross-cutting
// 401 / 403-before-parsing / 400 shape / no-store / denied-audit contract for
// POST is asserted once by route-contract.integration.test.ts (registry entry
// "POST teams/route.ts", Rule 60.23); this file keeps the route-specific cases
// and the complete role matrix (security). Only `@/auth` is mocked; the cache
// is the in-memory fake so the revalidation is observable.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});

const RANGE = "dateFrom=2026-10-01&dateTo=2026-10-03";
const create = (body: unknown) =>
  invoke(POST, { method: "POST", path: "/api/teams", body });
const listTeams = () =>
  invoke(GET, { method: "GET", path: `/api/teams?${RANGE}` });
const orgUnits = () =>
  invoke(getOrgUnits, { method: "GET", path: "/api/access/org-units" });

const GUILD = { name: "Platform Guild", departmentId: "dept-eng" };
const UUID_V4 =
  /^appteam-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REGISTRY_TEAM_IDS = accounts.map((a) => a.teamId);

beforeAll(ensureTestTable);
beforeEach(async () => {
  resetFakeCache();
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  signInAs("admin");
});

async function created(body: unknown = GUILD) {
  return expectData<AppTeam>(await create(body), [201]);
}

describe("POST /api/teams - who may create (Created app teams, user Q2)", () => {
  it.each(["admin", "orgAdmin"] as CallerName[])(
    "%s gets 201 with the AppTeam; the stored team equals it and the department name comes from the registry",
    async (caller) => {
      signInAs(caller);
      const team = AppTeamSchema.parse(await created());
      expect(team).toMatchObject({
        name: "Platform Guild",
        departmentId: "dept-eng",
        departmentName: "Engineering",
        createdBy: CALLERS[caller].oid,
        version: 1,
      });
      expect(await getAppTeam(team.teamId)).toEqual(team);
      expect(await listAppTeams()).toEqual([team]);
    },
  );

  // Complete role matrix (security): the team lead (team-scope admin) and a
  // department-scope admin hold admin scopes but not the create permission.
  it.each([
    "auditor",
    "teamAdminA",
    "deptAdminEng",
    "viewerNone",
    "memberA",
  ] as CallerName[])(
    "%s gets 403 FORBIDDEN even with an unparsable body (before parsing); nothing is written",
    async (caller) => {
      signInAs(caller);
      const before = await nonAuditItems();
      for (const body of [GUILD, "{not json"]) {
        await expectError(await create(body), 403, "FORBIDDEN");
      }
      expect(await nonAuditItems()).toEqual(before);
      expect(await listAppTeams()).toEqual([]);
      expect(await hasAppTeamName(GUILD.name)).toBe(false);
      expect(
        (await auditToday()).filter(
          (r) => r.action === "appteam.create" && r.result === "success",
        ),
      ).toEqual([]);
    },
  );
});

describe("POST /api/teams - the stored team and its audit record", () => {
  it("trims the name; the id is appteam-<uuid v4>, generated per create, and never a registry team id (T-MI3)", async () => {
    const first = await created({ ...GUILD, name: "  Platform Guild  " });
    const second = await created({
      name: "Another Guild",
      departmentId: "dept-ops",
    });
    expect(first.name).toBe("Platform Guild");
    expect(first.teamId).toMatch(UUID_V4);
    expect(second.teamId).toMatch(UUID_V4);
    expect(second.teamId).not.toBe(first.teamId);
    for (const id of [first.teamId, second.teamId]) {
      expect(REGISTRY_TEAM_IDS).not.toContain(id);
    }
    expect(second.departmentName).toBe("Ops");
  });

  it("writes one appteam.create success record with the actor and the team (Audit log; same transaction as the team)", async () => {
    const team = await created();
    const records = (await auditToday()).filter(
      (r) => r.action === "appteam.create",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "appteam.create",
      result: "success",
      category: "change",
      actor: CALLERS.admin.oid,
      teamId: team.teamId,
    });
    expect(await deniedToday()).toEqual([]);
  });

  it("revalidates the app-teams tag so the next org-units read lists the team (Created app teams: the route revalidates the team-list tags)", async () => {
    const before = await expectData<{ teams: { id: string }[] }>(
      await orgUnits(),
    );
    const team = await created();
    expect(revalidatedTags).toContain("app-teams");
    const after = await expectData<{ teams: { id: string }[] }>(
      await orgUnits(),
    );
    expect(before.teams.map((t) => t.id)).not.toContain(team.teamId);
    expect(after.teams.map((t) => t.id)).toContain(team.teamId);
  });
});

describe("POST /api/teams - duplicate names are 409 CONFLICT and write nothing (T-MI3)", () => {
  it.each([
    ["a created team's name, other case and padding", "  platform GUILD "],
    ["a created team's name, exactly", "Platform Guild"],
  ])("%s", async (_label, name) => {
    await created();
    const before = await nonAuditItems();
    const auditBefore = (await auditToday()).length;
    await expectError(
      await create({ name, departmentId: "dept-ops" }),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(before);
    expect(await listAppTeams()).toHaveLength(1);
    expect((await auditToday()).length).toBe(auditBefore);
  });

  it.each([
    ["a registry team's name (team-a is 'A'), lower-cased", "a"],
    ["a registry team's name (team-m is 'M'), padded", "  M  "],
  ])("%s", async (_label, name) => {
    const before = await nonAuditItems();
    await expectError(
      await create({ name, departmentId: "dept-eng" }),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(before);
    expect(await listAppTeams()).toEqual([]);
    expect(await hasAppTeamName(name)).toBe(false);
    expect(
      (await auditToday()).filter((r) => r.action === "appteam.create"),
    ).toEqual([]);
  });

  it("a multi-word registry name clashes case-insensitively too", async () => {
    await loadFixtures({
      accounts: [
        makeAccount(9, {
          teamId: "team-data",
          teamName: "Data Platform",
          departmentId: "dept-eng",
          departmentName: "Engineering",
        }),
      ],
    });
    await expectError(
      await create({ name: " data PLATFORM", departmentId: "dept-eng" }),
      409,
      "CONFLICT",
    );
    expect(await listAppTeams()).toEqual([]);
  });
});

describe("POST /api/teams - input is validated (Rule 10.3; Created app teams)", () => {
  it("an unknown department is 400 and writes nothing", async () => {
    const before = await nonAuditItems();
    await expectError(
      await create({ name: "Guild", departmentId: "dept-nowhere" }),
      400,
      "BAD_REQUEST",
    );
    expect(await nonAuditItems()).toEqual(before);
    expect(await hasAppTeamName("Guild")).toBe(false);
  });

  it.each([
    ["a body teamId (a registry id)", { ...GUILD, teamId: "team-a" }],
    [
      "a body teamId shaped like a generated id",
      { ...GUILD, teamId: "appteam-00000000-0000-4000-8000-000000000099" },
    ],
  ])(
    "%s is refused 400 (T-MI3: the id is never taken from the body) and nothing is stored under it",
    async (_label, body) => {
      const before = await nonAuditItems();
      await expectError(await create(body), 400, "BAD_REQUEST");
      expect(await nonAuditItems()).toEqual(before);
      expect(await getAppTeam(body.teamId)).toBeNull();
      expect(await listAppTeams()).toEqual([]);
    },
  );

  it.each([
    ["a whitespace-only name", { name: "   ", departmentId: "dept-eng" }],
    [
      "a name over 80 characters",
      { name: "x".repeat(81), departmentId: "dept-eng" },
    ],
    ["a missing department", { name: "Guild" }],
  ])("%s is 400 and writes nothing", async (_label, body) => {
    const before = await nonAuditItems();
    await expectError(await create(body), 400, "BAD_REQUEST");
    expect(await nonAuditItems()).toEqual(before);
  });

  it("an 80-character name (after trimming) is accepted", async () => {
    const team = await created({
      name: ` ${"x".repeat(80)} `,
      departmentId: "dept-eng",
    });
    expect(team.name).toBe("x".repeat(80));
  });
});

describe("GET /api/teams stays the Bedrock team list (Data Model - Entity: AppTeam; App Teams spec - Teams without an AWS account)", () => {
  it("has no row for a created team: not a $0 row, not by id and not by name", async () => {
    await loadFixtures({ rollups: rollups() });
    const before = await expectData<{ teams: unknown[] }>(await listTeams());
    expect(before.teams.length).toBeGreaterThan(0);

    const team = await created();
    resetFakeCache();
    const after = await expectData<{ teams: unknown[] }>(await listTeams());

    expect(after).toEqual(before);
    const text = JSON.stringify(after);
    expect(text).not.toContain(team.teamId);
    expect(text).not.toContain(team.name);
  });
});

// Source: docs/specs/2026-05-15-data-model.md - "Departments (unit DP1,
// 2026-12-02)" (DP-D1 no department record: a department exists while an
// account or a created team is in it; DP-D2 one id function; DP-D3 a new
// department never inherits old access, reserved ids read per candidate and
// uncached) and docs/specs/2026-11-10-access-control.md - "Name a new
// department" (DP-D5 who, DP-D6 audit, T-DP-T1..T3, T-DP1..T-DP9). The body
// names exactly one of departmentId and departmentName. The 401, 403 before
// parsing, no-store and denied-audit cases stay with the route-contract suite
// (Rule 60.23); this block adds the role table for the new body (security).
//
// Planned guards: the `permit` callback of POST in app/api/teams/route.ts for
// 403 before parsing (DP-D5: no second check on the body); departmentIdFor in
// lib/data/access/department-id.ts for the id, the match and the reserved ids;
// CreateAppTeamInputSchema in packages/shared for the both/neither 400.
type OrgUnitsBody = {
  teams: { id: string; name: string; departmentId: string }[];
  departments: { id: string; name: string }[];
};
const orgData = async () => expectData<OrgUnitsBody>(await orgUnits());
const NO_LETTER = "Department name must contain a letter or digit";
const LAB = { name: "Lab Guild", departmentName: "Research Lab" };

describe("POST /api/teams - a new department by name (DP-D2, T-DP1)", () => {
  it("201: a dept-<slug> id and the name as typed; org-units then lists the department and the team, with no AWS account", async () => {
    const team = await created({ ...LAB, departmentName: "  Research Lab " });
    expect(team).toMatchObject({
      name: "Lab Guild",
      departmentId: "dept-research-lab",
      departmentName: "Research Lab",
      version: 1,
    });
    expect(await getAppTeam(team.teamId)).toEqual(team);
    const data = await orgData();
    expect(data.departments).toContainEqual({
      id: "dept-research-lab",
      name: "Research Lab",
    });
    expect(data.teams).toContainEqual(
      expect.objectContaining({
        id: team.teamId,
        departmentId: "dept-research-lab",
        hasAwsAccount: false,
      }),
    );
  });

  it("two teams in one new department make one department, and a later team can name it by id (DP-D1)", async () => {
    const first = await created(LAB);
    const second = await created({
      name: "Lab Two",
      departmentName: "research LAB",
    });
    const third = await created({
      name: "Lab Three",
      departmentId: first.departmentId,
    });
    expect(second.departmentId).toBe(first.departmentId);
    expect(third).toMatchObject({
      departmentId: first.departmentId,
      departmentName: "Research Lab",
    });
    const data = await orgData();
    expect(
      data.departments.filter((d) => d.id === first.departmentId),
    ).toHaveLength(1);
  });

  it("a team name that collides is still 409 and makes no department (name rules unchanged)", async () => {
    const before = await nonAuditItems();
    await expectError(
      await create({ name: " a ", departmentName: "Brand New" }),
      409,
      "CONFLICT",
    );
    expect(await nonAuditItems()).toEqual(before);
    expect((await orgData()).departments.map((d) => d.name)).not.toContain(
      "Brand New",
    );
  });
});

describe("POST /api/teams - the same department by another spelling is the same department (DP-D2, T-DP2, T-DP-T3)", () => {
  // One row per class.
  it.each([
    ["other case", "RESEARCH lab"],
    ["outer spaces", "   Research Lab   "],
    ["collapsed inner spaces", "Research     Lab"],
  ])(
    "%s of a created team's department: the existing id and the existing name, no second department",
    async (_label, typed) => {
      const first = await created(LAB);
      const second = await created({
        name: "Second Guild",
        departmentName: typed,
      });
      expect(second).toMatchObject({
        departmentId: first.departmentId,
        departmentName: "Research Lab",
      });
      const data = await orgData();
      expect(
        data.departments.filter((d) => d.name.toLowerCase().includes("lab")),
      ).toHaveLength(1);
    },
  );

  it("the registry's department by another case and padding: its id and its name", async () => {
    const team = await created({
      name: "Eng Guild",
      departmentName: " ENGINEERING ",
    });
    expect(team).toMatchObject({
      departmentId: "dept-eng",
      departmentName: "Engineering",
    });
  });

  it("another Unicode form (NFD against a stored NFC name) is the same department", async () => {
    await loadFixtures({
      accounts: [
        makeAccount(9, {
          teamId: "team-cafe",
          teamName: "Cafe Ops",
          departmentId: "dept-caf",
          departmentName: "Café",
        }),
      ],
    });
    const team = await created({
      name: "Cafe Guild",
      departmentName: "Café",
    });
    expect(team).toMatchObject({
      departmentId: "dept-caf",
      departmentName: "Café",
    });
  });

  // Rule 60.10, DP-D2: both lists are read uncached on a create. The cached
  // registry and directory are primed by org-units, then one list changes.
  it.each([
    [
      "an account added after the registry was cached",
      async () => {
        await loadFixtures({
          accounts: [
            makeAccount(8, {
              teamId: "team-late",
              teamName: "Late",
              departmentId: "dept-late",
              departmentName: "Late Dept",
            }),
          ],
        });
      },
    ],
    [
      "a created team added after the directory was cached",
      async () => {
        ok(
          await createAppTeam(
            {
              name: "Late",
              departmentId: "dept-late",
              departmentName: "Late Dept",
            },
            seedCtx(),
          ),
        );
      },
    ],
  ])("%s", async (_label, arrange) => {
    await orgData();
    await arrange();
    const team = await created({
      name: "Next Guild",
      departmentName: "late DEPT",
    });
    expect(team).toMatchObject({
      departmentId: "dept-late",
      departmentName: "Late Dept",
    });
  });
});

describe("POST /api/teams - exactly one of departmentId and departmentName (T-DP3, DP-D3 bounds)", () => {
  it.each([
    [
      "both",
      {
        name: "Guild",
        departmentId: "dept-eng",
        departmentName: "Engineering",
      },
    ],
    ["neither", { name: "Guild" }],
    ["a blank department name", { name: "Guild", departmentName: "   " }],
    [
      "a department name over 80 characters",
      { name: "Guild", departmentName: "d".repeat(81) },
    ],
  ])("%s is 400 and nothing is written", async (_label, body) => {
    const before = await nonAuditItems();
    await expectError(await create(body), 400, "BAD_REQUEST");
    expect(await nonAuditItems()).toEqual(before);
    expect(await listAppTeams()).toEqual([]);
  });

  it("an 80-character department name (after trimming) is accepted", async () => {
    const team = await created({
      name: "Guild",
      departmentName: ` ${"d".repeat(80)} `,
    });
    expect(team.departmentName).toBe("d".repeat(80));
  });

  it.each(["!!!", " - ", "éè"])(
    "a department name %j with no letter or digit is 400 and writes nothing, no fallback id (DP-D2, T-DP6)",
    async (departmentName) => {
      const before = await nonAuditItems();
      const res = await expectError(
        await create({ name: "Guild", departmentName }),
        400,
        "BAD_REQUEST",
      );
      expect(res.error.message).toBe(NO_LETTER);
      expect(await nonAuditItems()).toEqual(before);
      expect(await hasAppTeamName("Guild")).toBe(false);
    },
  );

  it("an unknown departmentId stays 400; an id held only by a created team is accepted (DP-D1)", async () => {
    await expectError(
      await create({ name: "Guild", departmentId: "dept-none" }),
      400,
      "BAD_REQUEST",
    );
    const lab = await created(LAB);
    const second = await created({
      name: "Guild",
      departmentId: lab.departmentId,
    });
    expect(second.departmentName).toBe("Research Lab");
  });
});

describe("POST /api/teams - who may name a new department (DP-D5, T-DP4, T-DP-T2)", () => {
  it("internal-org-admin: 201 and the same result as internal-admin", async () => {
    signInAs("orgAdmin");
    const team = await created(LAB);
    expect(team).toMatchObject({
      departmentId: "dept-research-lab",
      departmentName: "Research Lab",
      createdBy: CALLERS.orgAdmin.oid,
    });
    expect((await orgData()).departments).toContainEqual({
      id: "dept-research-lab",
      name: "Research Lab",
    });
  });

  // Role table (security): the leads in scope, an auditor, a viewer and a
  // member, each with a VALID body that names a new department.
  it.each([
    "teamAdminA",
    "deptAdminEng",
    "auditor",
    "viewerNone",
    "memberA",
  ] as CallerName[])(
    "%s with a valid new-department body gets 403 FORBIDDEN, nothing is written, no department appears",
    async (caller) => {
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(await create(LAB), 403, "FORBIDDEN");
      expect(await nonAuditItems()).toEqual(before);
      expect(await listAppTeams()).toEqual([]);
      signInAs("admin");
      const data = await orgData();
      expect(data.departments.map((d) => d.id)).not.toContain(
        "dept-research-lab",
      );
      expect(data.departments.map((d) => d.name)).not.toContain("Research Lab");
    },
  );
});

describe("POST /api/teams - the audit record of a new department (DP-D6, T-DP9)", () => {
  const onlyRecord = async () => {
    const records = (await auditToday()).filter(
      (r) => r.action === "appteam.create",
    );
    expect(records).toHaveLength(1);
    return records[0]!;
  };

  it("a new department: after carries departmentCreated true, the id and the name, and nothing else new", async () => {
    const team = await created(LAB);
    const record = await onlyRecord();
    expect(record.after).toMatchObject({
      teamId: team.teamId,
      version: 1,
      departmentCreated: true,
      departmentId: "dept-research-lab",
      departmentName: "Research Lab",
    });
    expect(Object.keys(record.after ?? {}).sort()).toEqual([
      "departmentCreated",
      "departmentId",
      "departmentName",
      "teamId",
      "version",
    ]);
  });

  it.each([
    ["by name", { name: "Guild", departmentName: "engineering" }],
    ["by id", { name: "Guild", departmentId: "dept-eng" }],
  ])(
    "an existing department %s: no departmentCreated and no new field",
    async (_label, body) => {
      await created(body);
      const record = await onlyRecord();
      expect(Object.keys(record.after ?? {}).sort()).toEqual([
        "teamId",
        "version",
      ]);
    },
  );
});

// T-DP7 / T-DP-T1 end to end: a department id that an access record still
// names, with no account and no team in the department, is never given to a
// new department of the same name (DP-D3). The four sources: an admin scope, a
// pending department-scope invite, a visibility entry and a group mapping.
describe("POST /api/teams - a new department never takes a reserved id (DP-D3, T-DP7, T-DP-T1)", () => {
  const SOURCES: [ReservedSource, string, string][] = [
    ["adminScope", "dept-x", "X"],
    ["pendingInvite", "dept-y", "Y"],
    ["visibility", "dept-z", "Z"],
    ["groupMapping", "dept-w", "W"],
  ];

  it("all four sources: X, Y, Z and W each get another id", async () => {
    for (const [source, id] of SOURCES) {
      await reserveDepartmentId(source, id, CALLERS.viewerNone.oid);
    }
    for (const [, id, name] of SOURCES) {
      const team = await created({
        name: `Team ${name}`,
        departmentName: name,
      });
      expect(team).toMatchObject({
        departmentId: `${id}-2`,
        departmentName: name,
      });
    }
  });

  it("the old scope holder cannot read or manage the new department's team", async () => {
    await reserveDepartmentId("adminScope", "dept-x", CALLERS.viewerNone.oid);
    const team = await created({ name: "Team X", departmentName: "X" });
    expect(team.departmentId).not.toBe("dept-x");

    signInAs("viewerNone");
    const data = await orgData();
    expect(data.teams.map((t) => t.id)).not.toContain(team.teamId);
    expect(data.departments.map((d) => d.id)).not.toContain(team.departmentId);
    const read = await invoke(getMembers, {
      method: "GET",
      path: `/api/teams/${team.teamId}/members`,
      params: { id: team.teamId },
    });
    expect(read.status).toBe(404);
    const write = await invoke(postMember, {
      method: "POST",
      path: `/api/teams/${team.teamId}/members`,
      params: { id: team.teamId },
      body: { oid: PEOPLE.alice.oid },
    });
    expect([403, 404]).toContain(write.status);
    expect(await affiliationOf(PEOPLE.alice.oid)).toBeNull();
  });

  it("a record written after an earlier create applies at once: the reserved ids are read uncached (Rule 60.10)", async () => {
    await created({ name: "Team Warm", departmentName: "Warm Dept" });
    await reserveDepartmentId("visibility", "dept-r");
    const team = await created({ name: "Team R", departmentName: "R" });
    expect(team.departmentId).toBe("dept-r-2");
  });
});
