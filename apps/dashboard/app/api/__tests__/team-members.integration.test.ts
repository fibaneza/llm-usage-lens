import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createAppTeam } from "@/lib/data/access/app-teams";
import { resetDeniedAudit } from "@/lib/data/access/audit";
import {
  ctxAt,
  ok,
  seedSsoAffiliation,
} from "@/test/support/access-test-support";
import { createPendingItem, listPendingFor } from "@/lib/data/access/pending";
import {
  installLiteLLM,
  seedLiteLLMConnection,
} from "@/test/support/invite-accept-support";
import {
  CALLERS,
  MISSING,
  PEOPLE,
  affiliationOf,
  auditToday,
  deniedToday,
  expectData,
  expectError,
  expectOneDenied,
  expectSameBody,
  invoke,
  nonAuditItems,
  seedCtx,
  seedMember,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";
import { loadManager } from "@/lib/api/matrix-route";
import {
  FOREIGN_TENANT,
  seedSignedIn,
} from "@/test/support/invite-accept-support";

import { DELETE } from "../teams/[id]/members/[oid]/route";
import { GET, POST } from "../teams/[id]/members/route";

// Source: docs/specs/2026-11-10-access-control.md - "API routes (additions)"
// (/api/teams/[id]/members GET, POST; /api/teams/[id]/members/[oid] DELETE:
// per matrix), "Permission matrix" (add an unaffiliated user or pending
// email/UPN, remove a member: internal-admin, internal-org-admin any team,
// internal-team-admin on teams in scope), "Membership, admin scopes and
// lifecycle" (member of at most one team: 409 ALREADY_AFFILIATED; Joiner:
// pending item by email/UPN), "Identity, SSO mapping and defaults" (SSO > UI:
// 409 MANAGED_BY_SSO), "Enforcement" items 2 (403 before parsing; identical
// 404 for out-of-scope and missing), 4 (no-store), 6 (Zod, version -> 409,
// same-origin, JSON content type, body teamId equals path -> 400), "Audit log"
// (one success record per write; a 400, a 404 for a missing target and a 409
// write none; one `denied` per authorization refusal incl. an out-of-scope
// 404, D17/T22), threats T3, T10, T15. Spec: Access Control "API routes (additions)".
// Org (test/fixtures/scope-fixtures.ts): team-a, team-b in dept-eng; team-c in dept-ops.
// Callers: admin, orgAdmin, teamAdminA (scope team-a), deptAdminEng (scope
// dept-eng), memberA/memberB (member only), viewerNone, auditor. Only `@/auth`
// is mocked.
// INV2 T-IV7: LiteLLM is configured with an in-process fake so that any call
// from the add-member route would be recorded.
vi.hoisted(() => {
  process.env.LITELLM_SERVICE_KEY = "sk-fake-key-000";
  process.env.LITELLM_ALLOWED_HOSTS = "litellm.test:4000";
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

// D-TM2a / B4: the configured Entra tenant is the one the seeded identities
// (matrix-route-support seedIdentity) belong to; a foreign-tenant identity is
// seeded explicitly. B3: loadManager delegates to the real one and a test makes
// it answer null once.
const SEEDED_TENANT = "00000000-0000-4000-8000-0000000000ff";
let tenantConfigured = true;
vi.mock("@/env", async (orig) => {
  const env = { ...(await orig<typeof import("@/env")>()).env };
  Object.defineProperty(env, "AUTH_MICROSOFT_ENTRA_ID_ISSUER", {
    get: () =>
      tenantConfigured
        ? "https://login.microsoftonline.com/00000000-0000-4000-8000-0000000000ff/v2.0"
        : undefined,
    enumerable: true,
  });
  return { env };
});
vi.mock("@/lib/api/matrix-route", async (orig) => {
  const real = await orig<typeof import("@/lib/api/matrix-route")>();
  return { ...real, loadManager: vi.fn(real.loadManager) };
});

const LIST = "/api/teams/[id]/members";
const ITEM = "/api/teams/[id]/members/[oid]";
const listPath = (team: string) => `/api/teams/${team}/members`;
const itemPath = (team: string, oid: string) => `${listPath(team)}/${oid}`;

const list = (team: string, query = "") =>
  invoke(GET, {
    method: "GET",
    path: `${listPath(team)}${query}`,
    params: { id: team },
  });
const add = (team: string, body: unknown, extra = {}) =>
  invoke(POST, {
    method: "POST",
    path: listPath(team),
    params: { id: team },
    body,
    ...extra,
  });
const remove = (team: string, oid: string, body: unknown, extra = {}) =>
  invoke(DELETE, {
    method: "DELETE",
    path: itemPath(team, oid),
    params: { id: team, oid },
    body,
    ...extra,
  });

type Member = { oid: string; teamId: string; source: string; version: number };
const alice = PEOPLE.alice;
const bob = PEOPLE.bob;
const carol = PEOPLE.carol;

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  signInAs("admin");
});

// Callers whose role holds the permission for team-a (matrix row 1 and 4).
const CAN_WRITE_TEAM_A: CallerName[] = [
  "admin",
  "orgAdmin",
  "teamAdminA",
  "deptAdminEng",
];
// No write permission at all: 403 whatever the target (matrix "Others").
const CANNOT_WRITE: CallerName[] = [
  "auditor",
  "viewerNone",
  "memberA",
  "memberB",
];

describe("GET /api/teams/[id]/members", () => {
  it.each([...CAN_WRITE_TEAM_A, "auditor"] as CallerName[])(
    "%s lists the team's members as { data: { items } } with no-store",
    async (caller) => {
      await seedMember(alice.oid, "team-a");
      await seedMember(bob.oid, "team-a");
      await seedMember(carol.oid, "team-b");
      signInAs(caller);
      const data = await expectData<{ items: Member[]; cursor?: string }>(
        await list("team-a"),
      );
      const oids = data.items.map((m) => m.oid);
      expect(oids).toEqual(
        expect.arrayContaining([alice.oid, bob.oid, CALLERS.memberA.oid]),
      );
      expect(oids).not.toContain(carol.oid);
      expect(oids).not.toContain(CALLERS.memberB.oid);
      for (const m of data.items) {
        expect(m).toMatchObject({ teamId: "team-a", source: "ui", version: 1 });
      }
      expect(data.cursor).toBeUndefined();
    },
  );

  it.each([...CAN_WRITE_TEAM_A, "auditor"] as CallerName[])(
    "%s sees displayName and email on each in-scope row, null when the identity is unknown, and no identity internals (F11)",
    async (caller) => {
      await seedMember(alice.oid, "team-a");
      signInAs(caller);
      const data = await expectData<{
        items: (Member & {
          displayName: string | null;
          email: string | null;
        })[];
      }>(await list("team-a"));
      const named = data.items.find((m) => m.oid === alice.oid);
      expect(named).toMatchObject({
        displayName: alice.name,
        email: alice.email,
      });
      // memberA signed in nowhere: no IDENT# item, so null, never a crash.
      const unknown = data.items.find((m) => m.oid === CALLERS.memberA.oid);
      expect(unknown).toMatchObject({ displayName: null, email: null });
      const text = JSON.stringify(data);
      for (const internal of ["failedAttempts", "lockedUntil", "authMethod"]) {
        expect(text).not.toContain(internal);
      }
    },
  );

  it("an empty team is 200 with no items", async () => {
    const data = await expectData<{ items: Member[] }>(await list("team-c"));
    expect(data.items).toEqual([]);
  });

  it.each([
    ["viewerNone", "team-a"],
    ["memberB", "team-a"],
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
  ] as const)(
    "%s reading %s gets the same 404 as a missing team, with no denied record (reads are metric-only)",
    async (caller, team) => {
      await seedMember(alice.oid, team);
      signInAs(caller);
      const outOfScope = await expectError(await list(team), 404, "NOT_FOUND");
      signInAs("admin");
      const missing = await expectError(await list(MISSING), 404, "NOT_FOUND");
      expectSameBody(outOfScope, missing, team, MISSING, alice.oid);
      expect(await deniedToday()).toEqual([]);
    },
  );

  it("paginates over GSI1 with ?limit and an opaque cursor, following it to the end", async () => {
    await seedMember(alice.oid, "team-c");
    await seedMember(bob.oid, "team-c");
    await seedMember(carol.oid, "team-c");
    const first = await expectData<{ items: Member[]; cursor?: string }>(
      await list("team-c", "?limit=2"),
    );
    expect(first.items).toHaveLength(2);
    expect(typeof first.cursor).toBe("string");
    expect(first.cursor).not.toContain("MEMBERS#");
    const second = await expectData<{ items: Member[]; cursor?: string }>(
      await list(
        "team-c",
        `?limit=2&cursor=${encodeURIComponent(first.cursor!)}`,
      ),
    );
    expect(second.items).toHaveLength(1);
    expect(second.cursor).toBeUndefined();
    expect([...first.items, ...second.items].map((m) => m.oid).sort()).toEqual(
      [alice.oid, bob.oid, carol.oid].sort(),
    );
  });

  it.each([
    ["a tampered cursor", "?limit=2&cursor=not-a-real-cursor"],
    ["a zero limit", "?limit=0"],
    ["a non-numeric limit", "?limit=abc"],
  ])("400 BAD_REQUEST for %s", async (_name, query) => {
    await seedMember(alice.oid, "team-a");
    await expectError(await list("team-a", query), 400, "BAD_REQUEST");
  });

  it.each(["x".repeat(129), "a\u0001b"])(
    "400 BAD_REQUEST for a malformed path id %j",
    async (id) => {
      await expectError(await list(id), 400, "BAD_REQUEST");
    },
  );
});

describe("POST /api/teams/[id]/members", () => {
  it.each(CAN_WRITE_TEAM_A)(
    "%s adds an unaffiliated user: a ui affiliation at version 1 and one affiliation.add success record",
    async (caller) => {
      signInAs(caller);
      const data = await expectData<Member>(
        await add("team-a", { oid: alice.oid }),
        [200, 201],
      );
      expect(data).toMatchObject({
        oid: alice.oid,
        teamId: "team-a",
        source: "ui",
        version: 1,
      });
      expect(await affiliationOf(alice.oid)).toMatchObject({
        teamId: "team-a",
        source: "ui",
      });
      const records = await auditToday();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "affiliation.add",
        result: "success",
        category: "change",
        actor: CALLERS[caller].oid,
        teamId: "team-a",
      });
      expect(await deniedToday()).toEqual([]);
    },
  );

  it("a department-scope admin adds to any team of the department (team-b), not only the first", async () => {
    signInAs("deptAdminEng");
    await expectData(await add("team-b", { oid: alice.oid }), [200, 201]);
    expect(await affiliationOf(alice.oid)).toMatchObject({ teamId: "team-b" });
  });

  it("accepts a body teamId that equals the path", async () => {
    await expectData(
      await add("team-a", { oid: alice.oid, teamId: "team-a" }),
      [200, 201],
    );
  });

  it("accepts application/json with a charset parameter", async () => {
    await expectData(
      await add(
        "team-a",
        { oid: alice.oid },
        { contentType: "application/json; charset=utf-8" },
      ),
      [200, 201],
    );
  });

  it.each([
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
  ] as const)(
    "%s adding to %s (out of scope): the same 404 as a missing team, nothing written, one denied NOT_FOUND record",
    async (caller, team) => {
      signInAs(caller);
      const before = await nonAuditItems();
      const outOfScope = await expectError(
        await add(team, { oid: alice.oid }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(alice.oid)).toBeNull();
      expect(await auditToday()).toHaveLength(1);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.add",
        code: "NOT_FOUND",
      });
      signInAs("admin");
      const missing = await expectError(
        await add(MISSING, { oid: alice.oid }),
        404,
        "NOT_FOUND",
      );
      expectSameBody(outOfScope, missing, team, MISSING);
    },
  );

  it("an admin adding to a team that does not exist gets 404 and writes no record at all (the target is missing, not refused)", async () => {
    await expectError(await add(MISSING, { oid: alice.oid }), 404, "NOT_FOUND");
    expect(await auditToday()).toEqual([]);
    expect(await deniedToday()).toEqual([]);
  });

  // Source: Access Control spec - "Created app teams" (a created team can take
  // members; covered by a department scope through its stored departmentId);
  // the team lookup is lib/api/org-lookup.ts findTeam (M2).
  describe("a created app team (M2)", () => {
    const seedCreated = async (departmentId: string) =>
      ok(
        await createAppTeam(
          {
            name: `Guild ${departmentId}`,
            departmentId,
            departmentName: departmentId === "dept-eng" ? "Engineering" : "Ops",
          },
          ctxAt(undefined, `req-seed-${departmentId}`),
        ),
      );
    const UNKNOWN_APPTEAM = "appteam-00000000-0000-4000-8000-0000000000aa";

    it("takes a member: 201, the affiliation points at the created team", async () => {
      const team = await seedCreated("dept-eng");
      const data = await expectData<Member>(
        await add(team.teamId, { oid: alice.oid }),
        [200, 201],
      );
      expect(data).toMatchObject({ oid: alice.oid, teamId: team.teamId });
      expect(await affiliationOf(alice.oid)).toMatchObject({
        teamId: team.teamId,
      });
    });

    it("a department-scope admin adds to a created team of its department, and gets the missing-team 404 for another department's", async () => {
      const mine = await seedCreated("dept-eng");
      const foreign = await seedCreated("dept-ops");
      signInAs("deptAdminEng");
      await expectData(await add(mine.teamId, { oid: alice.oid }), [200, 201]);
      const outOfScope = await expectError(
        await add(foreign.teamId, { oid: bob.oid }),
        404,
        "NOT_FOUND",
      );
      expect(await affiliationOf(bob.oid)).toBeNull();
      signInAs("admin");
      const missing = await expectError(
        await add(UNKNOWN_APPTEAM, { oid: bob.oid }),
        404,
        "NOT_FOUND",
      );
      expectSameBody(outOfScope, missing, foreign.teamId, UNKNOWN_APPTEAM);
    });

    it("an unknown appteam- id is still the missing-team 404, with no record", async () => {
      await expectError(
        await add(UNKNOWN_APPTEAM, { oid: alice.oid }),
        404,
        "NOT_FOUND",
      );
      expect(await auditToday()).toEqual([]);
    });
  });

  describe.each(CANNOT_WRITE)("as %s (no write permission)", (caller) => {
    beforeEach(() => signInAs(caller));

    it("403 FORBIDDEN even for its own team, the table is untouched, one denied record with the fixed route pattern", async () => {
      const before = await nonAuditItems();
      await expectError(
        await add("team-a", { oid: alice.oid }),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await auditToday()).toHaveLength(1);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.add",
        code: "FORBIDDEN",
        route: { method: "POST", pattern: LIST },
      });
    });

    it("403 comes before parsing and before any read: a malformed id, malformed body, wrong content type and foreign origin all stay 403", async () => {
      const longId = "x".repeat(200);
      for (const call of [
        { team: "team-a", body: "{not json" },
        { team: "team-a", body: {} },
        { team: longId, body: { oid: alice.oid } },
        {
          team: "team-a",
          body: { oid: alice.oid },
          extra: { contentType: "text/plain" },
        },
        {
          team: "team-a",
          body: { oid: alice.oid },
          extra: { origin: "https://evil.example.test" },
        },
      ]) {
        await expectError(
          await add(call.team, call.body, call.extra),
          403,
          "FORBIDDEN",
        );
      }
      expect(await affiliationOf(alice.oid)).toBeNull();
      await expectError(
        await add(longId, { oid: alice.oid }),
        403,
        "FORBIDDEN",
      );
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.add",
        code: "FORBIDDEN",
        route: { method: "POST", pattern: LIST },
        forbiddenRaw: [longId],
      });
    });
  });

  it.each([
    ["no Content-Type", null],
    ["text/plain", "text/plain"],
    ["form encoded", "application/x-www-form-urlencoded"],
  ])(
    "400 BAD_REQUEST for %s; nothing stored or audited",
    async (_n, contentType) => {
      await expectError(
        await add("team-a", { oid: alice.oid }, { contentType }),
        400,
        "BAD_REQUEST",
      );
      expect(await affiliationOf(alice.oid)).toBeNull();
      expect(await auditToday()).toEqual([]);
      expect(await deniedToday()).toEqual([]);
    },
  );

  it.each([
    ["invalid JSON", "{not json"],
    ["an empty object (neither oid nor emailOrUpn)", {}],
    ["a non-object body", "[]"],
    [
      "both oid and emailOrUpn",
      { oid: alice.oid, emailOrUpn: "alice@company.com" },
    ],
    ["an empty oid", { oid: "" }],
    ["an oid over 128 characters", { oid: "o".repeat(129) }],
    ["a non-string oid", { oid: 7 }],
    ["an emailOrUpn that is not an address", { emailOrUpn: "not an email" }],
    ["an empty emailOrUpn", { emailOrUpn: "" }],
    [
      "a body teamId that differs from the path",
      { oid: alice.oid, teamId: "team-b" },
    ],
  ])(
    "400 BAD_REQUEST for %s; nothing stored, no record, no denied record",
    async (_n, body) => {
      await expectError(await add("team-a", body), 400, "BAD_REQUEST");
      expect(await affiliationOf(alice.oid)).toBeNull();
      expect(await auditToday()).toEqual([]);
      expect(await deniedToday()).toEqual([]);
    },
  );

  it.each(["x".repeat(129), "a\u0001b"])(
    "400 BAD_REQUEST for a malformed path id %j (a permitted caller)",
    async (team) => {
      await expectError(
        await add(team, { oid: alice.oid }),
        400,
        "BAD_REQUEST",
      );
      expect(await auditToday()).toEqual([]);
    },
  );

  it("409 ALREADY_AFFILIATED when the user already has a member team (any team); use move; nothing new is audited", async () => {
    await seedMember(alice.oid, "team-b");
    for (const team of ["team-a", "team-b"]) {
      await expectError(
        await add(team, { oid: alice.oid }),
        409,
        "ALREADY_AFFILIATED",
      );
    }
    expect(await affiliationOf(alice.oid)).toMatchObject({ teamId: "team-b" });
    expect(await auditToday()).toEqual([]);
    expect(await deniedToday()).toEqual([]);
  });

  it("409 ALREADY_AFFILIATED also when the existing affiliation is SSO-sourced", async () => {
    await seedSsoAffiliation(alice.oid, "team-b");
    await expectError(
      await add("team-a", { oid: alice.oid }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(await affiliationOf(alice.oid)).toMatchObject({
      teamId: "team-b",
      source: "sso",
    });
  });

  describe("a pending member (email or UPN not yet signed in)", () => {
    it("creates a pending affiliation with the address lower-cased, audited as pending.create; it grants no affiliation", async () => {
      signInAs("deptAdminEng");
      const data = await expectData<{
        kind: string;
        emailOrUpn: string;
        teamId: string;
      }>(
        await add("team-a", { emailOrUpn: "Jane.Doe@Company.com" }),
        [200, 201],
      );
      expect(data).toMatchObject({
        kind: "affiliation",
        emailOrUpn: "jane.doe@company.com",
        teamId: "team-a",
      });
      expect(await listPendingFor(["jane.doe@company.com"])).toHaveLength(1);
      const records = await auditToday();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "pending.create",
        result: "success",
        actor: CALLERS.deptAdminEng.oid,
      });
      const members = await expectData<{ items: Member[] }>(
        await list("team-a"),
      );
      expect(members.items.map((m) => m.oid).join()).not.toContain("jane");
    });

    // T-TM4 (Access Control - Invites in the member list, D-R4-3): one email
    // holds one invite; ALREADY_AFFILIATED is kept for a member of a team.
    it("T-TM4: 409 ALREADY_INVITED when the address already has a pending member item (any case, any team); no second item, no record", async () => {
      await expectData(
        await add("team-a", { emailOrUpn: "jane@company.com" }),
        [200, 201],
      );
      const before = (await auditToday()).length;
      await expectError(
        await add("team-b", { emailOrUpn: "JANE@company.com" }),
        409,
        "ALREADY_INVITED",
      );
      expect(await listPendingFor(["jane@company.com"])).toHaveLength(1);
      expect((await auditToday()).length).toBe(before);
    });

    it("an out-of-scope team admin gets the 404 and one denied record, and no pending item is written", async () => {
      signInAs("teamAdminA");
      await expectError(
        await add("team-b", { emailOrUpn: "jane@company.com" }),
        404,
        "NOT_FOUND",
      );
      expect(await listPendingFor(["jane@company.com"])).toEqual([]);
      await expectOneDenied({
        actor: CALLERS.teamAdminA.oid,
        action: "affiliation.add",
        code: "NOT_FOUND",
      });
    });
  });
});

describe("DELETE /api/teams/[id]/members/[oid]", () => {
  it.each(CAN_WRITE_TEAM_A)(
    "%s removes a member at the current version: the affiliation is gone and one affiliation.remove success record is written",
    async (caller) => {
      await seedMember(alice.oid, "team-a");
      signInAs(caller);
      await expectData(await remove("team-a", alice.oid, { version: 1 }));
      expect(await affiliationOf(alice.oid)).toBeNull();
      const records = await auditToday();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "affiliation.remove",
        result: "success",
        category: "change",
        actor: CALLERS[caller].oid,
        teamId: "team-a",
      });
    },
  );

  it("404 NOT_FOUND for a user who is not a member of the path team (never the other team's member); no record at all", async () => {
    await seedMember(alice.oid, "team-b");
    const a = await expectError(
      await remove("team-a", alice.oid, { version: 1 }),
      404,
      "NOT_FOUND",
    );
    const b = await expectError(
      await remove("team-a", bob.oid, { version: 1 }),
      404,
      "NOT_FOUND",
    );
    expectSameBody(a, b, alice.oid, bob.oid);
    expect(await affiliationOf(alice.oid)).toMatchObject({ teamId: "team-b" });
    expect(await auditToday()).toEqual([]);
    expect(await deniedToday()).toEqual([]);
  });

  it.each([
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
  ] as const)(
    "%s removing from %s (out of scope): 404, the member stays, one denied NOT_FOUND record",
    async (caller, team) => {
      await seedMember(alice.oid, team);
      signInAs(caller);
      await expectError(
        await remove(team, alice.oid, { version: 1 }),
        404,
        "NOT_FOUND",
      );
      expect(await affiliationOf(alice.oid)).toMatchObject({ teamId: team });
      expect(await auditToday()).toHaveLength(1);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.remove",
        code: "NOT_FOUND",
      });
    },
  );

  describe.each(CANNOT_WRITE)("as %s (no write permission)", (caller) => {
    beforeEach(() => signInAs(caller));

    it("403 before parsing and before any read, the member stays, one denied record with the fixed route pattern and no raw path", async () => {
      await seedMember(alice.oid, "team-a");
      const before = await nonAuditItems();
      const longId = "x".repeat(200);
      await expectError(
        await remove(longId, "also bad".repeat(40), "{not json"),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.remove",
        code: "FORBIDDEN",
        route: { method: "DELETE", pattern: ITEM },
        forbiddenRaw: [longId],
      });
    });
  });

  it("409 CONFLICT for a stale version; the member stays and nothing is audited", async () => {
    await seedMember(alice.oid, "team-a");
    await expectError(
      await remove("team-a", alice.oid, { version: 5 }),
      409,
      "CONFLICT",
    );
    expect(await affiliationOf(alice.oid)).toMatchObject({ version: 1 });
    expect(await auditToday()).toEqual([]);
    expect(await deniedToday()).toEqual([]);
  });

  it("409 MANAGED_BY_SSO for an SSO-sourced affiliation (T10); the member stays and nothing is audited", async () => {
    await seedSsoAffiliation(alice.oid, "team-a");
    await expectError(
      await remove("team-a", alice.oid, { version: 1 }),
      409,
      "MANAGED_BY_SSO",
    );
    expect(await affiliationOf(alice.oid)).toMatchObject({ source: "sso" });
    expect(await auditToday()).toEqual([]);
    expect(await deniedToday()).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["a body without a version", {}],
    ["a zero version", { version: 0 }],
    ["a non-integer version", { version: 1.5 }],
    ["a string version", { version: "1" }],
    ["invalid JSON", "{not json"],
  ])(
    "400 BAD_REQUEST for %s; the member stays, nothing audited",
    async (_n, body) => {
      await seedMember(alice.oid, "team-a");
      await expectError(
        await remove("team-a", alice.oid, body),
        400,
        "BAD_REQUEST",
      );
      expect(await affiliationOf(alice.oid)).not.toBeNull();
      expect(await auditToday()).toEqual([]);
      expect(await deniedToday()).toEqual([]);
    },
  );

  it("400 BAD_REQUEST for a wrong content type", async () => {
    await seedMember(alice.oid, "team-a");
    await expectError(
      await remove(
        "team-a",
        alice.oid,
        { version: 1 },
        { contentType: "text/plain" },
      ),
      400,
      "BAD_REQUEST",
    );
    expect(await affiliationOf(alice.oid)).not.toBeNull();
  });

  it.each(["x".repeat(129), "a\u0001b"])(
    "400 BAD_REQUEST for a malformed oid %j (a permitted caller)",
    async (oid) => {
      await expectError(
        await remove("team-a", oid, { version: 1 }),
        400,
        "BAD_REQUEST",
      );
      expect(await auditToday()).toEqual([]);
    },
  );

  describe("a pending member", () => {
    const pendingFor = async (team: string) => {
      const created = await createPendingItem(
        { kind: "affiliation", emailOrUpn: "jane@company.com", teamId: team },
        seedCtx(),
      );
      if (!created.ok) throw new Error(created.code);
    };

    it("is removed by its address at the current version, audited as pending.delete", async () => {
      await pendingFor("team-a");
      signInAs("deptAdminEng");
      await expectData(
        await remove("team-a", "jane@company.com", { version: 1 }),
      );
      expect(await listPendingFor(["jane@company.com"])).toEqual([]);
      const records = await auditToday();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "pending.delete",
        result: "success",
        actor: CALLERS.deptAdminEng.oid,
      });
    });

    it("an out-of-scope team admin gets 404 with one denied record and the pending item stays", async () => {
      await pendingFor("team-b");
      signInAs("teamAdminA");
      await expectError(
        await remove("team-b", "jane@company.com", { version: 1 }),
        404,
        "NOT_FOUND",
      );
      expect(await listPendingFor(["jane@company.com"])).toHaveLength(1);
      await expectOneDenied({
        actor: CALLERS.teamAdminA.oid,
        action: "affiliation.remove",
        code: "NOT_FOUND",
      });
    });
  });
});

// Source: Access Control - "Placing a person by hand" (**Invite** is this route
// with `{ emailOrUpn }`, **Add to team** the same route with `{ oid }`; no new
// write route) and T-IV7 (they use the app-team routes: zero calls on the fake
// LiteLLM). The route is not changed by INV2. T-IV6 (a caller outside the
// team's scope is refused by the matrix, nothing written, one denied record) is
// the out-of-scope 404 case above; the 403-before-parsing case is the shared
// route-contract suite's.
describe("POST /api/teams/[id]/members - Invite and Add to team make no LiteLLM call (T-IV7)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["admin", "Invite (emailOrUpn)", { emailOrUpn: "jane@example.com" }],
    ["teamAdminA", "Add to team (oid)", { oid: alice.oid }],
  ] as const)(
    "%s: %s answers 201 and calls nothing on the fake LiteLLM",
    async (caller, _action, body) => {
      await seedLiteLLMConnection();
      const fake = installLiteLLM([]);
      signInAs(caller);
      await expectData(await add("team-a", body), [200, 201]);
      expect(fake.calls).toEqual([]);
    },
  );
});

// Source: Access Control - "Invites in the member list (unit TM2)" (409
// ALREADY_INVITED for an email that already has a pending invite;
// ALREADY_AFFILIATED for the email of a member of a team; both messages name
// the other team only when the caller may see it, otherwise "another team";
// agent decision D-R4-3), T-TM4, threat T15 (a Lead must not learn the teams
// outside its scope). Two created app teams carry distinctive names: Guild
// dept-eng (in the scope of deptAdminEng) and Guild dept-ops (not).
describe("POST /api/teams/[id]/members by email - ALREADY_INVITED and ALREADY_AFFILIATED name the other team only in scope (T-TM4)", () => {
  const seedGuild = async (departmentId: "dept-eng" | "dept-ops") =>
    ok(
      await createAppTeam(
        {
          name: `Guild ${departmentId}`,
          departmentId,
          departmentName: departmentId === "dept-eng" ? "Engineering" : "Ops",
        },
        ctxAt(undefined, `req-seed-${departmentId}`),
      ),
    );
  const MESSAGE_LEAKS = ["Guild dept-ops", "dept-ops"];

  it("an existing invite to a team in the caller's scope: 409 ALREADY_INVITED naming that team (internal-admin and a department lead)", async () => {
    const eng = await seedGuild("dept-eng");
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "jane@company.com",
          teamId: eng.teamId,
        },
        seedCtx(),
      ),
    );
    for (const caller of ["admin", "deptAdminEng"] as const) {
      signInAs(caller);
      const res = await expectError(
        await add("team-a", { emailOrUpn: "Jane@company.com" }),
        409,
        "ALREADY_INVITED",
      );
      expect(res.error.message).toContain("Guild dept-eng");
    }
  });

  it("an existing invite to a team outside the caller's scope: the department lead gets ALREADY_INVITED with 'another team' and no name; internal-admin gets the name", async () => {
    const ops = await seedGuild("dept-ops");
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "jane@company.com",
          teamId: ops.teamId,
        },
        seedCtx(),
      ),
    );
    signInAs("deptAdminEng");
    const lead = await expectError(
      await add("team-a", { emailOrUpn: "jane@company.com" }),
      409,
      "ALREADY_INVITED",
    );
    expect(lead.error.message).toContain("another team");
    for (const leak of MESSAGE_LEAKS) {
      expect(JSON.stringify(lead)).not.toContain(leak);
    }
    signInAs("admin");
    const admin = await expectError(
      await add("team-a", { emailOrUpn: "jane@company.com" }),
      409,
      "ALREADY_INVITED",
    );
    expect(admin.error.message).toContain("Guild dept-ops");
  });

  it("the email of a member of a team in scope: 409 ALREADY_AFFILIATED naming that team, no invite written", async () => {
    const eng = await seedGuild("dept-eng");
    await seedMember(bob.oid, eng.teamId);
    signInAs("deptAdminEng");
    const res = await expectError(
      await add("team-a", { emailOrUpn: bob.email.toUpperCase() }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(res.error.message).toContain("Guild dept-eng");
    expect(await listPendingFor([bob.email])).toEqual([]);
    expect(await affiliationOf(bob.oid)).toMatchObject({ teamId: eng.teamId });
  });

  it("the email of a member of a team outside the caller's scope: ALREADY_AFFILIATED with 'another team' and no name for the lead; the name for internal-admin; no invite written", async () => {
    const ops = await seedGuild("dept-ops");
    await seedMember(bob.oid, ops.teamId);
    signInAs("deptAdminEng");
    const lead = await expectError(
      await add("team-a", { emailOrUpn: bob.email }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(lead.error.message).toContain("another team");
    for (const leak of MESSAGE_LEAKS) {
      expect(JSON.stringify(lead)).not.toContain(leak);
    }
    signInAs("admin");
    const admin = await expectError(
      await add("team-a", { emailOrUpn: bob.email }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(admin.error.message).toContain("Guild dept-ops");
    expect(await listPendingFor([bob.email])).toEqual([]);
  });

  // The spec says only that ALREADY_AFFILIATED "keeps its meaning: the person
  // is a member of a team" (Invites in the member list); a member of this very
  // team is a member of a team, as the oid add already answers.
  it("the email of a member of this team is ALREADY_AFFILIATED, and no redundant invite is written", async () => {
    await seedMember(alice.oid, "team-a");
    await expectError(
      await add("team-a", { emailOrUpn: alice.email }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(await listPendingFor([alice.email])).toEqual([]);
  });

  it("an email nobody holds still creates the invite: 201 (case d, unchanged)", async () => {
    await expectData(
      await add("team-a", { emailOrUpn: "fresh@company.com" }),
      [200, 201],
    );
    expect(await listPendingFor(["fresh@company.com"])).toHaveLength(1);
  });

  // D-R4-3 (the message reads as the spec says), T-TM4 (the team clause: "to
  // <team>" in scope, "another team" otherwise).
  it("ALREADY_INVITED reads exactly 'This person already has a pending invite to <team>' in scope and '... to another team' out of scope (D-R4-3, T-TM4)", async () => {
    const eng = await seedGuild("dept-eng");
    const ops = await seedGuild("dept-ops");
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "in@company.com",
          teamId: eng.teamId,
        },
        seedCtx(),
      ),
    );
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "out@company.com",
          teamId: ops.teamId,
        },
        seedCtx(),
      ),
    );
    signInAs("deptAdminEng");
    const inScope = await expectError(
      await add("team-a", { emailOrUpn: "in@company.com" }),
      409,
      "ALREADY_INVITED",
    );
    expect(inScope.error.message).toBe(
      "This person already has a pending invite to Guild dept-eng",
    );
    const outScope = await expectError(
      await add("team-a", { emailOrUpn: "out@company.com" }),
      409,
      "ALREADY_INVITED",
    );
    expect(outScope.error.message).toBe(
      "This person already has a pending invite to another team",
    );
  });

  // D-TM2a (add by email of a member is ALREADY_AFFILIATED), T-TM4, T-R4-1:
  // the check must not be skipped when the manager lookup answers null; the
  // route uses the actor matrixWrite resolved, or fails closed.
  it.each(CAN_WRITE_TEAM_A)(
    "%s: when the manager lookup answers null the add-by-email of a member still writes no invite and is not 201 (D-TM2a, fail closed)",
    async (caller) => {
      await seedMember(alice.oid, "team-c");
      signInAs(caller);
      vi.mocked(loadManager).mockResolvedValueOnce(null);
      const res = await add("team-a", { emailOrUpn: alice.email });
      expect(res.status).not.toBe(201);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await listPendingFor([alice.email])).toEqual([]);
      expect(await affiliationOf(alice.oid)).toMatchObject({
        teamId: "team-c",
      });
    },
  );

  // T-R4-1 (one bindable predicate: the invite's tenant, a person): an
  // identity that could never bind to the invite must not block it.
  it.each([
    [
      "an identity of another tenant",
      async (email: string) =>
        seedSignedIn("00000000-0000-4000-8000-0000000003f5", {
          email,
          upn: email,
          tid: FOREIGN_TENANT,
        }),
      "00000000-0000-4000-8000-0000000003f5",
    ],
    [
      "the master user (a non-person)",
      async (email: string) =>
        putRaw({
          PK: "IDENT#00000000-0000-4000-8000-0000000003f6",
          SK: "META",
          gsi1pk: "IDENTS",
          gsi1sk: "IDENT#00000000-0000-4000-8000-0000000003f6",
          oid: "00000000-0000-4000-8000-0000000003f6",
          tid: SEEDED_TENANT,
          upn: email,
          email,
          displayName: "Master",
          lastSignInAt: "2026-01-01T00:00:00.000Z",
          lastSeenRoles: ["internal-viewer"],
          authMethod: "master",
          version: 1,
        }),
      "00000000-0000-4000-8000-0000000003f6",
    ],
  ] as const)(
    "%s with the same email, a member of another team, does not make the add-by-email 409 ALREADY_AFFILIATED: the invite is created (T-R4-1, D-TM2d)",
    async (_name, seed, oid) => {
      const email = "shared@company.com";
      await seed(email);
      await seedMember(oid, "team-c");
      signInAs("admin");
      await expectData(await add("team-a", { emailOrUpn: email }), [201]);
      expect(await listPendingFor([email])).toHaveLength(1);
    },
  );

  // D-TM2a (fail toward blocking): with no tenant configured, a member of
  // another team still blocks; a master identity alone does not (T-R4-1).
  describe("no tenant configured", () => {
    beforeEach(() => {
      tenantConfigured = false;
    });
    afterEach(() => {
      tenantConfigured = true;
    });

    it("a member of another team: 409 ALREADY_AFFILIATED, no invite written; a master identity with the email alone does not block (201) (D-TM2a, T-R4-1)", async () => {
      await seedMember(alice.oid, "team-c");
      signInAs("admin");
      await expectError(
        await add("team-a", { emailOrUpn: alice.email }),
        409,
        "ALREADY_AFFILIATED",
      );
      expect(await listPendingFor([alice.email])).toEqual([]);

      const email = "solo-master@company.com";
      const oid = "00000000-0000-4000-8000-0000000003f7";
      await putRaw({
        PK: `IDENT#${oid}`,
        SK: "META",
        gsi1pk: "IDENTS",
        gsi1sk: `IDENT#${oid}`,
        oid,
        tid: SEEDED_TENANT,
        upn: email,
        email,
        displayName: "Master",
        lastSignInAt: "2026-01-01T00:00:00.000Z",
        lastSeenRoles: ["internal-viewer"],
        authMethod: "master",
        version: 1,
      });
      await seedMember(oid, "team-c");
      await expectData(await add("team-a", { emailOrUpn: email }), [201]);
      expect(await listPendingFor([email])).toHaveLength(1);
    });
  });
});
