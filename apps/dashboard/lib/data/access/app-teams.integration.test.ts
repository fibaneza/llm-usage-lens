import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clearTable, ensureTestTable } from "@/test/support/test-support";

// Pages of 2 items so GSI1 pagination is exercised with a handful of teams
// (Rule 20.6); every other command goes to DynamoDB Local unchanged.
const queryCalls = vi.hoisted(() => ({ count: 0, scans: 0 }));
// One-shot TransactionConflict: the next `conflicts` TransactWriteCommands
// are cancelled the way real DynamoDB cancels a colliding transaction
// (TransactionConflict on the first item, None elsewhere) without being sent.
const collide = vi.hoisted(() => ({ conflicts: 0 }));
vi.mock("@/lib/dynamodb", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/dynamodb")>("@/lib/dynamodb");
  return {
    ...actual,
    getDocumentClient: () => {
      const real = actual.getDocumentClient();
      return new Proxy(real, {
        get(target, prop) {
          if (prop !== "send") return Reflect.get(target, prop);
          return async (command: unknown) => {
            if (
              command instanceof TransactWriteCommand &&
              collide.conflicts > 0
            ) {
              collide.conflicts -= 1;
              const count = command.input.TransactItems?.length ?? 0;
              throw new TransactionCanceledException({
                message: "Transaction cancelled",
                $metadata: {},
                CancellationReasons: Array.from({ length: count }, (_, i) => ({
                  Code: i === 0 ? "TransactionConflict" : "None",
                })),
              });
            }
            if (command instanceof ScanCommand) queryCalls.scans += 1;
            if (command instanceof QueryCommand && command.input.IndexName) {
              queryCalls.count += 1;
              command.input.Limit = 2;
            }
            return (target.send as (c: unknown) => Promise<unknown>).call(
              target,
              command,
            );
          };
        },
      });
    },
  };
});

import { auditRecords, ctxAt, ok } from "@/test/support/access-test-support";
import { testDoc, TEST_TABLE_NAME } from "@/test/support/test-support";

import { grantAdminScope } from "./admin-scopes";
import { addMember, removeMember } from "./affiliations";
import { createGroupMapping, updateGroupMapping } from "./group-mappings";
import { createPendingItem } from "./pending";
import { putTeamVisibility } from "./visibility";
import { putTeamLink } from "@/lib/data/litellm/team-links";

import {
  createAppTeam,
  deleteAppTeam,
  getAppTeam,
  hasAppTeamName,
  listAppTeams,
  updateAppTeam,
} from "./app-teams";

// Source: docs/specs/2026-05-15-data-model.md — "Entity: AppTeam" (access
// patterns, AppTeamNameClaim in the same TransactWriteItems as the team and
// its audit record; list loops on LastEvaluatedKey, Rule 20.6); Access Control
// — "Created app teams", T-MI3.
const UUID_ID =
  /^appteam-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const input = (name: string) => ({
  name,
  departmentId: "dept-eng",
  departmentName: "Engineering",
});

async function allItems() {
  const res = await testDoc().send(
    new ScanCommand({ TableName: TEST_TABLE_NAME }),
  );
  return res.Items ?? [];
}
const nonAudit = async () =>
  (await allItems()).filter((i) => !String(i.PK).startsWith("AUDIT#"));

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  queryCalls.count = 0;
  queryCalls.scans = 0;
  collide.conflicts = 0;
});

describe("createAppTeam", () => {
  it("stores the team, the name claim and one appteam.create record", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    expect(team).toMatchObject({
      name: "Platform Guild",
      departmentId: "dept-eng",
      departmentName: "Engineering",
      createdBy: ctxAt().actor,
      createdAt: "2026-11-14T10:00:00.000Z",
      version: 1,
    });
    expect(team.teamId).toMatch(UUID_ID);

    const items = await nonAudit();
    expect(items.map((i) => i.PK).sort()).toEqual(
      [`APPTEAM#${team.teamId}`, "APPTEAMNAME#platform guild"].sort(),
    );
    const claim = items.find((i) => i.PK === "APPTEAMNAME#platform guild");
    expect(claim).toMatchObject({ SK: "OWNER", teamId: team.teamId });
    expect(items.find((i) => i.PK === `APPTEAM#${team.teamId}`)).toMatchObject({
      SK: "META",
      gsi1pk: "APPTEAMS",
      gsi1sk: `APPTEAM#${team.teamId}`,
    });

    const records = await auditRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "appteam.create",
      category: "change",
      result: "success",
      target: { type: "team", id: team.teamId },
      teamId: team.teamId,
      after: { teamId: team.teamId, version: 1 },
    });
  });

  it("trims the stored name", async () => {
    const team = ok(await createAppTeam(input("  Padded  "), ctxAt()));
    expect(team.name).toBe("Padded");
    expect(await hasAppTeamName("padded")).toBe(true);
  });

  it.each([
    ["the same name", "Platform Guild"],
    ["a different case", "PLATFORM guild"],
    ["surrounding spaces", "  Platform Guild  "],
  ])(
    "returns CONFLICT for %s and writes no team and no audit record",
    async (_l, dup) => {
      const first = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
      const before = await allItems();

      expect(
        await createAppTeam(input(dup), ctxAt(undefined, "req-2")),
      ).toEqual({
        ok: false,
        code: "CONFLICT",
      });

      expect(await allItems()).toEqual(before);
      expect(await listAppTeams()).toEqual([first]);
      expect(await auditRecords()).toHaveLength(1);
    },
  );

  it("generates a different appteam-<uuid> id on every create (T-MI3)", async () => {
    const a = ok(await createAppTeam(input("One"), ctxAt()));
    const b = ok(await createAppTeam(input("Two"), ctxAt(undefined, "req-2")));
    expect(a.teamId).toMatch(UUID_ID);
    expect(b.teamId).toMatch(UUID_ID);
    expect(a.teamId).not.toBe(b.teamId);
  });
});

describe("listAppTeams", () => {
  it("returns an empty list when none exist", async () => {
    expect(await listAppTeams()).toEqual([]);
  });

  it("returns every created team, looping on LastEvaluatedKey (Rule 20.6)", async () => {
    const created = [];
    for (let i = 0; i < 5; i += 1) {
      created.push(
        ok(
          await createAppTeam(input(`Team ${i}`), ctxAt(undefined, `req-${i}`)),
        ),
      );
    }
    queryCalls.count = 0;
    const listed = await listAppTeams();
    expect(listed.map((t) => t.teamId).sort()).toEqual(
      created.map((t) => t.teamId).sort(),
    );
    // Pages of 2 over 5 teams: more than one Query call proves the loop.
    expect(queryCalls.count).toBeGreaterThanOrEqual(3);
  });

  it("does not list name claims or other GSI1 entities", async () => {
    ok(await createAppTeam(input("Only"), ctxAt()));
    expect(await listAppTeams()).toHaveLength(1);
  });
});

describe("getAppTeam", () => {
  it("returns the team by id and null for a missing or registry id", async () => {
    const team = ok(await createAppTeam(input("Findable"), ctxAt()));
    expect(await getAppTeam(team.teamId)).toEqual(team);
    expect(
      await getAppTeam("appteam-00000000-0000-4000-8000-0000000000ff"),
    ).toBeNull();
    expect(await getAppTeam("team-payments")).toBeNull();
  });
});

describe("hasAppTeamName", () => {
  it("is case-insensitive and trimmed, and false for an unused name", async () => {
    ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    expect(await hasAppTeamName("Platform Guild")).toBe(true);
    expect(await hasAppTeamName("  PLATFORM GUILD ")).toBe(true);
    expect(await hasAppTeamName("Platform")).toBe(false);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Edit a created team"
// (unit TP1): name and department change, `appteam.update` audited with the
// old and new values, a stale version is a conflict (T-TP3); Data Model -
// "Entity: AppTeam" (the AppTeamNameClaim moves in the same
// TransactWriteItems; no new key shape). Planned guard: updateAppTeam in
// lib/data/access/app-teams.ts (versioned conditional Update, claim Delete +
// Put, one audit item through commitAudited).
const edit = (
  version: number,
  over: Partial<{
    name: string;
    departmentId: string;
    departmentName: string;
  }> = {},
) => ({
  name: "Renamed Guild",
  departmentId: "dept-ops",
  departmentName: "Ops",
  version,
  ...over,
});
const UPDATER = "00000000-0000-4000-8000-0000000000bb";
const updateCtx = (requestId = "req-2") => ({
  ...ctxAt(undefined, requestId),
  actor: UPDATER,
});

describe("updateAppTeam", () => {
  it("changes name and department, bumps the version and keeps id, creator and createdAt (T-TP4)", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    const updated = ok(await updateAppTeam(team.teamId, edit(1), updateCtx()));
    expect(updated).toEqual({
      ...team,
      name: "Renamed Guild",
      departmentId: "dept-ops",
      departmentName: "Ops",
      version: 2,
    });
    expect(updated.createdBy).toBe(ctxAt().actor);
    expect(await getAppTeam(team.teamId)).toEqual(updated);
    expect(await listAppTeams()).toEqual([updated]);
  });

  it("trims the stored name", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    const updated = ok(
      await updateAppTeam(
        team.teamId,
        edit(1, { name: "  Padded  " }),
        updateCtx(),
      ),
    );
    expect(updated.name).toBe("Padded");
    expect(await hasAppTeamName("padded")).toBe(true);
  });

  it("moves the name claim in the same write: old name free, new name owned, no extra item shape (T-TP4)", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    ok(await updateAppTeam(team.teamId, edit(1), updateCtx()));

    expect(await hasAppTeamName("Platform Guild")).toBe(false);
    expect(await hasAppTeamName("renamed guild")).toBe(true);
    const items = await nonAudit();
    expect(items.map((i) => i.PK).sort()).toEqual(
      [`APPTEAM#${team.teamId}`, "APPTEAMNAME#renamed guild"].sort(),
    );
    expect(
      items.find((i) => i.PK === "APPTEAMNAME#renamed guild"),
    ).toMatchObject({ SK: "OWNER", teamId: team.teamId });
    // The old name can be taken by a new team; the new name cannot.
    ok(await createAppTeam(input("Platform Guild"), ctxAt(undefined, "req-3")));
    expect(
      await createAppTeam(input("Renamed Guild"), ctxAt(undefined, "req-4")),
    ).toEqual({ ok: false, code: "CONFLICT" });
  });

  it.each([
    ["its own name, department changed", "Platform Guild"],
    ["its own name in another case, department changed", "PLATFORM guild"],
  ])("keeps the claim when the name is %s", async (_l, name) => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    const updated = ok(
      await updateAppTeam(team.teamId, edit(1, { name }), updateCtx()),
    );
    expect(updated).toMatchObject({
      name,
      departmentId: "dept-ops",
      version: 2,
    });
    expect(await hasAppTeamName("platform guild")).toBe(true);
    expect((await nonAudit()).map((i) => i.PK).sort()).toEqual(
      [`APPTEAM#${team.teamId}`, "APPTEAMNAME#platform guild"].sort(),
    );
  });

  it("writes one appteam.update record with the old and new name and department (T-TP4)", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    ok(await updateAppTeam(team.teamId, edit(1), updateCtx()));
    const records = (await auditRecords()).filter(
      (r) => r.action === "appteam.update",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "appteam.update",
      category: "change",
      result: "success",
      actor: UPDATER,
      target: { type: "team", id: team.teamId },
      teamId: team.teamId,
      before: { name: "Platform Guild", departmentId: "dept-eng" },
      after: { name: "Renamed Guild", departmentId: "dept-ops" },
    });
  });

  it("returns CONFLICT for a stale version and changes nothing (T-TP3)", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    ok(await updateAppTeam(team.teamId, edit(1), updateCtx()));
    const before = await allItems();
    const auditBefore = await auditRecords();

    expect(
      await updateAppTeam(
        team.teamId,
        edit(1, { name: "Third Name" }),
        updateCtx("req-3"),
      ),
    ).toEqual({ ok: false, code: "CONFLICT" });

    expect(await allItems()).toEqual(before);
    expect(await auditRecords()).toEqual(auditBefore);
  });

  it.each([
    ["another created team's name, other case", "  PLATFORM guild "],
    ["another created team's name", "Platform Guild"],
  ])(
    "returns CONFLICT for %s and changes nothing (T-TP3)",
    async (_l, name) => {
      ok(await createAppTeam(input("Platform Guild"), ctxAt()));
      const mine = ok(
        await createAppTeam(input("Mine"), ctxAt(undefined, "req-2")),
      );
      const before = await allItems();

      expect(
        await updateAppTeam(mine.teamId, edit(1, { name }), updateCtx("req-3")),
      ).toEqual({ ok: false, code: "CONFLICT" });

      expect(await allItems()).toEqual(before);
      expect(await hasAppTeamName("mine")).toBe(true);
    },
  );

  it("returns NOT_FOUND for a team that does not exist and writes nothing (T-TP3)", async () => {
    const before = await allItems();
    expect(
      await updateAppTeam(
        "appteam-00000000-0000-4000-8000-0000000000ff",
        edit(1),
        updateCtx(),
      ),
    ).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await allItems()).toEqual(before);
  });

  it("never scans the table (data-model access patterns: Get / Query only)", async () => {
    const team = ok(await createAppTeam(input("Platform Guild"), ctxAt()));
    queryCalls.scans = 0;
    ok(await updateAppTeam(team.teamId, edit(1), updateCtx()));
    expect(queryCalls.scans).toBe(0);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Delete a created team"
// (unit TD1, Q-R4-2): only an empty team (no member, pending member invite,
// team admin scope or LiteLLM team link) is deleted, in one transaction that
// removes the team item, its name reservation and its visibility item on the
// team's version, with an `appteam.delete` record (before: name, department);
// the name is free again; nothing is written to LiteLLM. T-TD2, T-TD3.
const OID_ALICE = "00000000-0000-4000-8000-000000000a01";
let reqSeq = 0;
// The settle window is 10 s (Access Control - Delete a created team, Agent
// decisions 2026-12-01); time is driven by ctx.now, never by the clock.
const ADDED_AT = new Date("2026-12-01T10:00:00.000Z");
const AFTER_SETTLE = new Date(ADDED_AT.getTime() + 11_000);
const WITHIN_SETTLE = new Date(ADDED_AT.getTime() + 5_000);
const ctxN = () => ctxAt(undefined, `req-td-${++reqSeq}`);

const makeTeam = async (name = "Platform Guild") =>
  ok(await createAppTeam(input(name), ctxN()));

const blockers = {
  member: (teamId: string) => addMember({ oid: OID_ALICE, teamId }, ctxN()),
  invite: (teamId: string) =>
    createPendingItem(
      { kind: "affiliation", emailOrUpn: "new@company.com", teamId },
      ctxN(),
    ),
  admin: (teamId: string) =>
    grantAdminScope(
      { oid: OID_ALICE, scopeType: "team", scopeId: teamId },
      ctxN(),
    ),
  link: (teamId: string) =>
    putTeamLink({ teamId, litellmTeamId: "ll-team-1", version: null }, ctxN()),
};

// The four blockers return different result types; only ok-ness matters here.
async function place(kind: keyof typeof blockers, teamId: string) {
  const result = await blockers[kind](teamId);
  expect(result.ok).toBe(true);
}

// Items that point at a team, other than the team's own item and its name
// reservation (visibility, affiliation, invite, admin scope and link items).
async function itemsReferencing(teamId: string) {
  return (await nonAudit()).filter(
    (i) =>
      (i.teamId === teamId || i.scopeId === teamId) &&
      !String(i.PK).startsWith("APPTEAM#") &&
      !String(i.PK).startsWith("APPTEAMNAME#"),
  );
}

describe("deleteAppTeam - an empty team (T-TD2)", () => {
  it("removes the team, its name reservation and its visibility item and writes one appteam.delete record with the old name and department", async () => {
    const team = await makeTeam();
    ok(
      await putTeamVisibility(
        {
          teamId: team.teamId,
          teamLevel: "visible",
          userLevel: "own",
          version: null,
        },
        ctxN(),
      ),
    );
    expect((await nonAudit()).map((i) => i.PK)).toContain(
      `VIS#TEAM#${team.teamId}`,
    );

    const result = await deleteAppTeam(
      team.teamId,
      { version: team.version },
      ctxAt(undefined, "req-del"),
    );
    expect(result.ok).toBe(true);

    expect(await getAppTeam(team.teamId)).toBeNull();
    expect(await hasAppTeamName("Platform Guild")).toBe(false);
    expect(await nonAudit()).toEqual([]);
    const records = (await auditRecords()).filter(
      (r) => r.action === "appteam.delete",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "appteam.delete",
      target: { type: "team", id: team.teamId },
      teamId: team.teamId,
      before: { name: "Platform Guild", departmentId: "dept-eng" },
    });
  });

  it("frees the name: a team with the same name can be created again", async () => {
    const team = await makeTeam();
    ok(await deleteAppTeam(team.teamId, { version: 1 }, ctxN()));
    const again = await makeTeam("platform GUILD");
    expect(again.teamId).not.toBe(team.teamId);
    expect(await listAppTeams()).toEqual([again]);
  });

  it("leaves other teams and their name reservations untouched", async () => {
    const keep = await makeTeam("Keep");
    const drop = await makeTeam("Drop");
    ok(await deleteAppTeam(drop.teamId, { version: 1 }, ctxN()));
    expect(await listAppTeams()).toEqual([keep]);
    expect(await hasAppTeamName("Keep")).toBe(true);
  });

  it("an unknown team is NOT_FOUND and writes nothing", async () => {
    const before = await allItems();
    const result = await deleteAppTeam(
      "appteam-00000000-0000-4000-8000-0000000000ff",
      { version: 1 },
      ctxN(),
    );
    expect(result).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await allItems()).toEqual(before);
  });

  it("a stale version is CONFLICT and removes nothing", async () => {
    const team = await makeTeam();
    const before = await allItems();
    const result = await deleteAppTeam(team.teamId, { version: 9 }, ctxN());
    expect(result).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await allItems()).toEqual(before);
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });
});

describe("deleteAppTeam - not empty (T-TD2)", () => {
  it.each(["member", "invite", "admin", "link"] as const)(
    "a team holding a %s item is TEAM_NOT_EMPTY and nothing is removed",
    async (kind) => {
      const team = await makeTeam();
      await place(kind, team.teamId);
      const before = await allItems();
      const result = await deleteAppTeam(
        team.teamId,
        { version: team.version },
        ctxN(),
      );
      expect(result).toMatchObject({ ok: false, code: "TEAM_NOT_EMPTY" });
      expect(await allItems()).toEqual(before);
      expect(await getAppTeam(team.teamId)).toEqual(team);
      expect(await hasAppTeamName(team.name)).toBe(true);
    },
  );

  it("removing the last member makes the team deletable", async () => {
    const team = await makeTeam();
    ok(await blockers.member(team.teamId));
    expect(
      await deleteAppTeam(team.teamId, { version: 1 }, ctxN()),
    ).toMatchObject({ code: "TEAM_NOT_EMPTY" });
    ok(
      await removeMember(
        { oid: OID_ALICE, teamId: team.teamId, version: 1 },
        ctxN(),
      ),
    );
    // Amended (TD1 settle window, Access Control - Delete a created team,
    // Agent decisions 2026-12-01): the delete runs 10+ s after the adding write.
    expect(
      (
        await deleteAppTeam(
          team.teamId,
          { version: 1 },
          ctxAt(AFTER_SETTLE, "req-td-late"),
        )
      ).ok,
    ).toBe(true);
  });

  // Access Control - Delete a created team, Agent decisions (2026-12-01) (1),
  // T-TD3: a group mapping that targets the team blocks the delete.
  it("a group mapping targeting the team is TEAM_NOT_EMPTY, naming '1 group mapping', and nothing is removed", async () => {
    const team = await makeTeam();
    ok(
      await createGroupMapping(
        {
          groupId: "group-eng",
          target: { type: "team", id: team.teamId },
          scopedRole: "member",
        },
        ctxN(),
      ),
    );
    const before = await allItems();
    const result = await deleteAppTeam(team.teamId, { version: 1 }, ctxN());
    expect(result).toMatchObject({ ok: false, code: "TEAM_NOT_EMPTY" });
    expect(JSON.stringify(result)).toContain("1 group mapping");
    expect(await allItems()).toEqual(before);
    expect(await getAppTeam(team.teamId)).toEqual(team);
  });
});

// Access Control - Delete a created team, "No orphan" (T-TD3): a member,
// invite, admin or link write that runs while the team is being deleted lands
// before the emptiness check and blocks the delete, or is refused; it never
// ends on a deleted team. No sleeps: the calls are started together and the
// end state is checked, several rounds to give an interleaving a chance.
describe("deleteAppTeam - no orphan (T-TD3)", () => {
  const ROUNDS = 6;

  it.each(["member", "invite", "admin", "link"] as const)(
    "the %s write racing the delete never ends on a deleted team",
    async (kind) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        await clearTable();
        const team = await makeTeam();
        await Promise.allSettled([
          deleteAppTeam(team.teamId, { version: 1 }, ctxN()),
          blockers[kind](team.teamId),
        ]);
        if ((await getAppTeam(team.teamId)) === null) {
          expect(await itemsReferencing(team.teamId)).toEqual([]);
        }
      }
    },
  );

  it("all four writes racing the delete together never leave an item on a deleted team", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await clearTable();
      const team = await makeTeam();
      await Promise.allSettled([
        deleteAppTeam(team.teamId, { version: 1 }, ctxN()),
        blockers.member(team.teamId),
        blockers.invite(team.teamId),
        blockers.admin(team.teamId),
        blockers.link(team.teamId),
      ]);
      if ((await getAppTeam(team.teamId)) === null) {
        expect(await itemsReferencing(team.teamId)).toEqual([]);
      }
    }
  });

  it.each(["member", "invite", "admin", "link"] as const)(
    "after the delete, the %s write on that team is refused and creates nothing",
    async (kind) => {
      const team = await makeTeam();
      ok(await deleteAppTeam(team.teamId, { version: 1 }, ctxN()));
      const result = await blockers[kind](team.teamId);
      expect(result.ok).toBe(false);
      expect(await itemsReferencing(team.teamId)).toEqual([]);
    },
  );
});

// Access Control - Delete a created team, Agent decisions (2026-12-01), T-TD3.
describe("deleteAppTeam - group mappings on a deleted team (T-TD3)", () => {
  const mapping = (teamId: string, groupId = "group-eng") => ({
    groupId,
    target: { type: "team" as const, id: teamId },
    scopedRole: "member" as const,
  });

  it("after the delete, creating a mapping to that team is refused and writes nothing", async () => {
    const team = await makeTeam();
    ok(await deleteAppTeam(team.teamId, { version: 1 }, ctxN()));
    const before = await allItems();
    const result = await createGroupMapping(mapping(team.teamId), ctxN());
    expect(result.ok).toBe(false);
    expect(await allItems()).toEqual(before);
  });

  it("after the delete, retargeting an existing mapping to that team is refused and the mapping is unchanged", async () => {
    const team = await makeTeam();
    ok(
      await createGroupMapping(
        {
          groupId: "group-eng",
          target: { type: "department", id: "dept-eng" },
          scopedRole: "internal-team-admin",
        },
        ctxN(),
      ),
    );
    ok(await deleteAppTeam(team.teamId, { version: 1 }, ctxN()));
    const before = await allItems();
    const result = await updateGroupMapping(
      { ...mapping(team.teamId), scopedRole: "member", version: 1 },
      ctxN(),
    );
    expect(result.ok).toBe(false);
    expect(await allItems()).toEqual(before);
  });

  it("a mapping write racing the delete never leaves a mapping on a deleted team", async () => {
    for (let round = 0; round < 6; round += 1) {
      await clearTable();
      const team = await makeTeam();
      await Promise.allSettled([
        deleteAppTeam(team.teamId, { version: 1 }, ctxN()),
        createGroupMapping(mapping(team.teamId), ctxN()),
      ]);
      if ((await getAppTeam(team.teamId)) === null) {
        const mappings = (await nonAudit()).filter(
          (i) => i.target?.id === team.teamId,
        );
        expect(mappings).toEqual([]);
      }
    }
  });
});

// Access Control - Delete a created team, Agent decisions (2026-12-01) (2),
// T-TD3: the settle window. Time comes from ctx.now only.
describe("deleteAppTeam - settle window (T-TD3)", () => {
  const addThenRemove = async (teamId: string) => {
    ok(await addMember({ oid: OID_ALICE, teamId }, ctxAt(ADDED_AT, "r-add")));
    ok(
      await removeMember(
        { oid: OID_ALICE, teamId, version: 1 },
        ctxAt(new Date(ADDED_AT.getTime() + 1_000), "r-rm"),
      ),
    );
  };

  it("an empty team added to less than 10 s ago is CONFLICT with the retry sentence, stays, and the mark is cleared", async () => {
    const team = await makeTeam();
    await addThenRemove(team.teamId);
    const before = await allItems();
    const result = await deleteAppTeam(
      team.teamId,
      { version: 1 },
      ctxAt(WITHIN_SETTLE, "r-del1"),
    );
    expect(result).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(JSON.stringify(result)).toContain(
      "The team changed a moment ago. Try again.",
    );
    expect(await getAppTeam(team.teamId)).not.toBeNull();
    expect(await hasAppTeamName(team.name)).toBe(true);
    expect(await allItems()).toEqual(before);
    // The mark is cleared: a write that needs a live team still works.
    ok(
      await addMember(
        { oid: OID_ALICE, teamId: team.teamId },
        ctxAt(WITHIN_SETTLE, "r-add2"),
      ),
    );
  });

  it("the same delete 10+ s after the last adding write succeeds, with the same version", async () => {
    const team = await makeTeam();
    await addThenRemove(team.teamId);
    const early = await deleteAppTeam(
      team.teamId,
      { version: 1 },
      ctxAt(WITHIN_SETTLE, "r-del1"),
    );
    expect(early.ok).toBe(false);
    const late = await deleteAppTeam(
      team.teamId,
      { version: 1 },
      ctxAt(AFTER_SETTLE, "r-del2"),
    );
    expect(late.ok).toBe(true);
    expect(await getAppTeam(team.teamId)).toBeNull();
  });
});

// Access Control - Delete a created team: "Nothing is written to LiteLLM".
// The delete is a data-access function: it never reaches the LiteLLM gateway
// (Rule 10.2, LiteLLM spec - Allowlist: only lib/litellm/** calls LiteLLM).
describe("deleteAppTeam - nothing is written to LiteLLM (T-TD2)", () => {
  it("app-teams.ts imports nothing from the LiteLLM gateway", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const source = readFileSync(
      resolve(import.meta.dirname, "app-teams.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["']@\/lib\/litellm\//);
  });
});

// Access Control - Delete a created team, Behaviours of the guard (B4): every
// add stamps the team item, so concurrent adds to one team collide on it in
// DynamoDB (TransactionConflict); the add path retries once, so they all
// succeed. DynamoDB Local cannot be made to conflict on demand, so the test
// starts five adds together (the item is the shared write target).
describe("addMember - concurrent adds to one created team (guard behaviours)", () => {
  it("five concurrent adds of different people all succeed", async () => {
    const team = await makeTeam();
    const oids = Array.from(
      { length: 5 },
      (_, i) => `00000000-0000-4000-8000-00000000b00${i}`,
    );
    const results = await Promise.all(
      oids.map((oid) => addMember({ oid, teamId: team.teamId }, ctxN())),
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
  });
});

// Access Control - Delete a created team, Behaviours of the guard (T-TD3):
// every write that adds to a created team (a member, an invite, a team admin,
// a LiteLLM team link, a group mapping) opts in to one resend on a
// TransactionConflict, so a single collision on the team item still adds.
describe("adds to a created team - one TransactionConflict is resent (guard behaviours)", () => {
  const adds = {
    ...blockers,
    mapping: (teamId: string) =>
      createGroupMapping(
        {
          groupId: "group-eng",
          target: { type: "team", id: teamId },
          scopedRole: "member",
        },
        ctxN(),
      ),
  };

  it.each(["member", "invite", "admin", "link", "mapping"] as const)(
    "the %s add that collides once still succeeds and lands on the team",
    async (kind) => {
      const team = await makeTeam();
      collide.conflicts = 1;

      const result = await adds[kind](team.teamId);

      expect(result.ok).toBe(true);
      expect(collide.conflicts).toBe(0);
      const landed = (await nonAudit()).filter(
        (i) =>
          (i.teamId === team.teamId ||
            i.scopeId === team.teamId ||
            i.target?.id === team.teamId) &&
          !String(i.PK).startsWith("APPTEAM"),
      );
      expect(landed.length).toBeGreaterThan(0);
    },
  );
});
