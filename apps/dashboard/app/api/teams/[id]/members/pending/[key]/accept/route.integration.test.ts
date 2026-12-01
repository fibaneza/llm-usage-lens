import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resetDeniedAudit } from "@/lib/data/access/audit";
import { revokeAdminScope } from "@/lib/data/access/admin-scopes";
import {
  getIdentityLink,
  getLiteLLMUserOwner,
  putIdentityLink,
  writeLiteLLMUserLink,
} from "@/lib/data/access/identity-links";
import { authorizePasswordUser } from "@/lib/auth/password-credentials";
import { completePasswordSetup } from "@/lib/auth/password-setup";
import { createAppTeam } from "@/lib/data/access/app-teams";
import { listPendingFor } from "@/lib/data/access/pending";
import {
  createPendingLiteLLMLink,
  getPendingLiteLLMLink,
} from "@/lib/data/access/pending-litellm-links";
import { createPasswordUser } from "@/lib/data/access/password-users";
import { grantRole } from "@/lib/data/access/role-grants";
import { seedSsoAffiliation } from "@/test/support/access-test-support";
import {
  CREDENTIAL_FIELDS,
  bumpInviteVersion,
  localIdentitiesWithEmail,
  readIdentityMeta,
  readUpnReservation,
  readUserRecord,
  removeIdentityRecord,
  removeInviteItem,
  seedNoSignInPerson,
  seedRecordWithoutIdentity,
} from "@/test/support/no-sign-in-support";
import { GOOD_PASSWORD } from "@/test/support/password-test-support";
import {
  FOREIGN_TENANT,
  JANE_OID,
  KEY,
  LL_USER,
  OTHER_OID,
  acceptPath,
  candidatesPath,
  installLiteLLM,
  linkIdentityToLiteLLMUser,
  seedAdminScopeInvite,
  seedInvite,
  seedLiteLLMConnection,
  seedSignedIn,
} from "@/test/support/invite-accept-support";
import {
  CALLERS,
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
  seedAdminScope,
  seedCtx,
  seedMember,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import { NOW, ctxAt, ok } from "@/test/support/access-test-support";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

import { GET as listIdentitiesGET } from "@/app/api/identities/route";

import { GET as membersGET } from "../../../route";
import { GET as candidatesGET } from "../candidates/route";
import { POST } from "./route";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Who, Target, Refusals, Write), "Permission matrix" (accept a
// pending invite: internal-admin, internal-org-admin any team, leads on teams
// in scope, others no; never one's own invite), "API routes" (POST
// /api/teams/[id]/members/pending/[key]/accept `{ oid, reason }` strict),
// threats T-INV1 to T-INV6. The cross-cutting 401 / 403-before-parsing / 400 /
// no-store / denied-audit cases come from the shared route-contract suite via
// test/route-registry.ts (Rule 60.23).
// Org (test/fixtures/scope-fixtures.ts): team-a, team-b in dept-eng; team-c in
// dept-ops. Callers: admin, orgAdmin, teamAdminA (scope team-a), deptAdminEng
// (scope dept-eng), memberA/memberB, viewerNone, auditor.
// Decisions: a replay (the key is no longer pending but the target already
// holds an affiliation on this very team) is 409 CONFLICT, while a key that is
// pending nowhere stays the same 404 as a missing one; a pending admin scope
// is not an acceptable invitation (404).
// INV2 T-IV7: LiteLLM is configured with an in-process fake, so a call from the
// accept route would be recorded; the variables are set before `@/env` loads.
vi.hoisted(() => {
  process.env.LITELLM_SERVICE_KEY = "sk-fake-key-000";
  process.env.LITELLM_ALLOWED_HOSTS = "litellm.test:4000";
});
// Unit AP2 seam (the AP1 race precedent, made deterministic): the real write,
// run after `beforeWrite` (when a test sets it) - the window between the
// route's reads and the transaction in which another request can change state.
const seam = vi.hoisted(() => ({
  beforeWrite: null as null | (() => Promise<void>),
}));
vi.mock("@/lib/data/access/pending", async (orig) => {
  const actual = await orig<typeof import("@/lib/data/access/pending")>();
  return {
    ...actual,
    acceptPendingInvite: async (
      ...args: Parameters<typeof actual.acceptPendingInvite>
    ) => {
      const hook = seam.beforeWrite;
      seam.beforeWrite = null;
      if (hook) await hook();
      return actual.acceptPendingInvite(...args);
    },
  };
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});
// The literal matches TENANT in invite-accept-support (a hoisted mock factory
// cannot read imports). A test clears `tenant.issuer` and restores it in
// afterEach to model "no Entra tenant configured".
const tenant = vi.hoisted(() => ({
  issuer:
    "https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0" as
      | string
      | undefined,
}));
const TENANT_ISSUER = tenant.issuer;
vi.mock("@/env", async (orig) => {
  const env = { ...(await orig<typeof import("@/env")>()).env };
  Object.defineProperty(env, "AUTH_MICROSOFT_ENTRA_ID_ISSUER", {
    get: () => tenant.issuer,
    enumerable: true,
  });
  return { env };
});

const REASON = "Confirmed with the invitee by phone";
type Member = { oid: string; teamId: string; source: string; version: number };

const accept = (
  team: string,
  key: string,
  body: unknown,
  extra: { contentType?: string | null; origin?: string | null } = {},
) =>
  invoke(POST, {
    method: "POST",
    path: acceptPath(team, key),
    params: { id: team, key },
    body,
    ...extra,
  });
const NOBODY = "nobody@example.com";
const acceptJane = (team = "team-a", key = KEY) =>
  accept(team, key, { oid: JANE_OID, reason: REASON });

// Success records only: a refusal writes a separate `denied` record.
const acceptRecords = async () =>
  (await auditToday()).filter(
    (r) => r.action === "affiliation.invite.accept" && r.result === "success",
  );

// Jane signed in with a UPN that differs from the invite key (the reason the
// invite did not bind at sign-in), a stored email that equals it.
async function seedJane() {
  await seedSignedIn(JANE_OID, {
    upn: "jane.doe@company.com",
    email: KEY,
    displayName: "Jane Doe",
  });
}

beforeAll(ensureTestTable);
afterEach(() => {
  tenant.issuer = TENANT_ISSUER;
  seam.beforeWrite = null;
});
beforeEach(async () => {
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  await seedJane();
  await seedInvite(KEY, "team-a");
  signInAs("admin");
});

const ALLOWED: CallerName[] = [
  "admin",
  "orgAdmin",
  "teamAdminA",
  "deptAdminEng",
];
const REFUSED: CallerName[] = ["memberA", "memberB", "viewerNone", "auditor"];

describe("POST .../pending/[key]/accept - role x action matrix (permission matrix row)", () => {
  it.each(ALLOWED)(
    "%s accepts a member invitation of team-a: a ui affiliation by oid, the invite gone, one affiliation.invite.accept record with key, oid, team and reason",
    async (caller) => {
      signInAs(caller);
      const data = await expectData<Member>(await acceptJane(), [200, 201]);
      expect(data).toMatchObject({
        oid: JANE_OID,
        teamId: "team-a",
        source: "ui",
        version: 1,
      });
      expect(await affiliationOf(JANE_OID)).toMatchObject({
        teamId: "team-a",
        source: "ui",
      });
      expect(await listPendingFor([KEY])).toEqual([]);
      const records = await acceptRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "affiliation.invite.accept",
        result: "success",
        category: "change",
        actor: CALLERS[caller].oid,
        teamId: "team-a",
        target: { type: "identity", id: JANE_OID },
      });
      const text = JSON.stringify(records[0]);
      expect(text).toContain(KEY);
      expect(text).toContain(REASON);
    },
  );

  it("a department-scope lead accepts for another team of the department (team-b)", async () => {
    await seedInvite("amy@example.com", "team-b");
    await seedSignedIn(OTHER_OID, { upn: "amy@example.com" });
    signInAs("deptAdminEng");
    await expectData(
      await accept("team-b", "amy@example.com", {
        oid: OTHER_OID,
        reason: REASON,
      }),
      [200, 201],
    );
    expect(await affiliationOf(OTHER_OID)).toMatchObject({ teamId: "team-b" });
  });

  it.each([
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
  ] as const)(
    "%s accepting for %s (out of scope) gets the same 404 as a missing key, one denied NOT_FOUND record, nothing written (T-INV5)",
    async (caller, team) => {
      await seedInvite(`oos-${team}@example.com`, team);
      signInAs(caller);
      const before = await nonAuditItems();
      const outOfScope = await expectError(
        await acceptJane(team, `oos-${team}@example.com`),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
      signInAs("admin");
      const missing = await expectError(
        await acceptJane("team-a", NOBODY),
        404,
        "NOT_FOUND",
      );
      expectSameBody(outOfScope, missing, team, NOBODY, JANE_OID);
    },
  );

  it.each(REFUSED)(
    "%s (no accept permission) gets 403 FORBIDDEN even for team-a; nothing written, one denied record (Audit log D17)",
    async (caller) => {
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(await acceptJane(), 403, "FORBIDDEN");
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "FORBIDDEN",
      });
    },
  );

  it("the sender, while their scope still covers the team, may accept their own invite", async () => {
    await clearTable();
    await seedWorld();
    await seedJane();
    await seedInvite(KEY, "team-a", CALLERS.teamAdminA.oid);
    signInAs("teamAdminA");
    await expectData(await acceptJane(), [200, 201]);
  });

  it("the sender who lost every scope is 403, and one whose scope moved to another team is the same 404 as a missing key (permission is the scope, never the sending)", async () => {
    await clearTable();
    await seedWorld();
    await seedJane();
    await seedInvite(KEY, "team-a", CALLERS.teamAdminA.oid);
    ok(
      await revokeAdminScope(
        {
          oid: CALLERS.teamAdminA.oid,
          scopeType: "team",
          scopeId: "team-a",
          version: 1,
        },
        seedCtx(),
      ),
    );
    signInAs("teamAdminA");
    await expectError(await acceptJane(), 403, "FORBIDDEN");
    await seedAdminScope(CALLERS.teamAdminA.oid, "team", "team-b");
    const moved = await expectError(await acceptJane(), 404, "NOT_FOUND");
    signInAs("admin");
    const missing = await expectError(
      await acceptJane("team-a", NOBODY),
      404,
      "NOT_FOUND",
    );
    expectSameBody(moved, missing, KEY);
    expect(await affiliationOf(JANE_OID)).toBeNull();
  });
});

describe("T-INV1 - only a server-computed target, strict body", () => {
  // T-TM2, T-R4-1 (Accept a pending invite, Target, superseded 2026-11-27 by
  // Approve, a confirmation): the target is a server-computed candidate for
  // every role, so internal-admin and internal-org-admin get the same 404.
  it.each(["admin", "orgAdmin", "teamAdminA", "deptAdminEng"] as const)(
    "%s cannot bind an oid outside the candidate set (T-TM2, T-R4-1): the same 404 body as a missing key, one denied NOT_FOUND record, nothing else written (T-INV1; Audit log D17, T22; coordinator ruling Q-W1)",
    async (caller) => {
      await seedSignedIn(PEOPLE.bob.oid, {
        upn: "bob@company.com",
        email: PEOPLE.bob.email,
      });
      signInAs(caller);
      const before = await nonAuditItems();
      const res = await expectError(
        await accept("team-a", KEY, { oid: PEOPLE.bob.oid, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
      signInAs("admin");
      const missing = await expectError(
        await acceptJane("team-a", NOBODY),
        404,
        "NOT_FOUND",
      );
      expectSameBody(res, missing, PEOPLE.bob.oid, KEY);
    },
  );

  const UNKNOWN_OID = "00000000-0000-4000-8000-0000000003f4";
  const FOREIGN_OID = "00000000-0000-4000-8000-0000000003f1";
  it.each(
    (["teamAdminA", "deptAdminEng"] as const).flatMap((caller) => [
      [caller, "an unknown oid (no identity item)", UNKNOWN_OID] as const,
      [caller, "a foreign-tenant oid", FOREIGN_OID] as const,
    ]),
  )(
    "%s accepting with %s gets the same 404 body as a missing key, exactly one denied NOT_FOUND record, nothing else written (R2-B1; Audit log D17, T22: no existence oracle)",
    async (caller, _name, oid) => {
      await seedSignedIn(FOREIGN_OID, { upn: KEY, tid: FOREIGN_TENANT });
      signInAs(caller);
      const before = await nonAuditItems();
      const res = await expectError(
        await accept("team-a", KEY, { oid, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      expect(await affiliationOf(oid)).toBeNull();
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
      signInAs("admin");
      const missing = await expectError(
        await acceptJane("team-a", NOBODY),
        404,
        "NOT_FOUND",
      );
      expectSameBody(res, missing, oid, KEY);
    },
  );

  it("with no Entra tenant configured an accept by an admin and by a lead is 404 and binds nothing (Accept a pending invite, Details: no-tenant decision; fail closed)", async () => {
    tenant.issuer = undefined;
    for (const caller of ["admin", "teamAdminA"] as const) {
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(await acceptJane(), 404, "NOT_FOUND");
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(JANE_OID)).toBeNull();
      expect(await acceptRecords()).toEqual([]);
    }
  });

  it.each([
    ["an identity that does not exist", "00000000-0000-4000-8000-0000000003f2"],
    ["an identity of another tenant", "00000000-0000-4000-8000-0000000003f3"],
  ])("internal-admin binding %s is 404 and writes nothing", async (_n, oid) => {
    await seedSignedIn("00000000-0000-4000-8000-0000000003f3", {
      tid: FOREIGN_TENANT,
    });
    const before = await nonAuditItems();
    await expectError(
      await accept("team-a", KEY, { oid, reason: REASON }),
      404,
      "NOT_FOUND",
    );
    expect(await nonAuditItems()).toEqual(before);
  });

  // T-TM2 (was: admin and org-admin may pick from the directory; superseded
  // 2026-11-27 by Approve, a confirmation: no directory pick for any role).
  it.each(["admin", "orgAdmin"] as const)(
    "%s naming an unaffiliated same-tenant identity that is not a key match is 404, one denied NOT_FOUND record, nothing written (T-TM2, T-R4-1)",
    async (caller) => {
      await seedSignedIn(PEOPLE.bob.oid, {
        upn: "robert@company.com",
        email: "robert@company.com",
      });
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", KEY, { oid: PEOPLE.bob.oid, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(PEOPLE.bob.oid)).toBeNull();
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
    },
  );

  it("matches the key case-insensitively in the path", async () => {
    await expectData(
      await acceptJane("team-a", "JANE@Example.com"),
      [200, 201],
    );
  });

  it.each([
    ["an extra key", { oid: JANE_OID, reason: REASON, teamId: "team-a" }],
    ["an extra version key", { oid: JANE_OID, reason: REASON, version: 1 }],
    [
      "a reason over 280 characters",
      { oid: JANE_OID, reason: "r".repeat(281) },
    ],
    ["a missing oid", { reason: REASON }],
    ["an empty oid", { oid: "", reason: REASON }],
    ["an oid over 128 characters", { oid: "o".repeat(129), reason: REASON }],
    ["a non-string oid", { oid: 7, reason: REASON }],
    [
      "an emailOrUpn target (no free-text target)",
      { emailOrUpn: KEY, reason: REASON },
    ],
    ["a non-object body", "[]"],
    ["invalid JSON", "{not json"],
  ])("400 BAD_REQUEST for %s; nothing written", async (_n, body) => {
    const before = await nonAuditItems();
    await expectError(await accept("team-a", KEY, body), 400, "BAD_REQUEST");
    expect(await nonAuditItems()).toEqual(before);
    expect(await acceptRecords()).toEqual([]);
  });

  // T-TM2 (API routes: `reason` optional, 0-280, stored only when sent).
  it.each(["admin", "orgAdmin", "teamAdminA", "deptAdminEng"] as const)(
    "%s accepts with no reason: 201, the member is bound and the audit record carries no reason (T-TM2)",
    async (caller) => {
      signInAs(caller);
      await expectData(
        await accept("team-a", KEY, { oid: JANE_OID }),
        [200, 201],
      );
      expect(await affiliationOf(JANE_OID)).toMatchObject({ teamId: "team-a" });
      const records = await acceptRecords();
      expect(records).toHaveLength(1);
      expect(JSON.stringify(records[0])).not.toContain('"reason"');
    },
  );

  it("an empty reason (length 0) is accepted and stored as no reason (T-TM2: 0-280)", async () => {
    await expectData(
      await accept("team-a", KEY, { oid: JANE_OID, reason: "" }),
      [200, 201],
    );
    const records = await acceptRecords();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toContain('"reason"');
  });

  it("accepts a reason of exactly 280 characters", async () => {
    await expectData(
      await accept("team-a", KEY, { oid: JANE_OID, reason: "r".repeat(280) }),
      [200, 201],
    );
  });

  it.each(["a\u0001b", "k".repeat(300)])(
    "400 BAD_REQUEST for a malformed path key %j",
    async (key) => {
      await expectError(
        await accept("team-a", key, { oid: JANE_OID, reason: REASON }),
        400,
        "BAD_REQUEST",
      );
    },
  );
});

describe("T-INV2 - the invitee cannot accept their own invite", () => {
  it.each(["teamAdminA", "admin"] as const)(
    "%s targeting their own oid is 403 FORBIDDEN, no write, no successful accept, one denied record (T-INV2; Audit log D17, orchestrator ruling 2026-11-18)",
    async (caller) => {
      const me = CALLERS[caller];
      await seedSignedIn(me.oid, {
        upn: me.email,
        email: me.email,
        roles: [...me.roles],
      });
      await seedInvite(me.email, "team-a");
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", me.email, { oid: me.oid, reason: REASON }),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(me.oid)).toBeNull();
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: me.oid,
        action: "affiliation.invite.accept",
        code: "FORBIDDEN",
      });
    },
  );
});

describe("T-INV3 - a target with a global role is PRIVILEGED_TARGET", () => {
  it.each(["internal-admin", "internal-org-admin", "internal-auditor"])(
    "a candidate whose claims carry %s is 409 PRIVILEGED_TARGET (also for a lead), no write, one denied record per refusal (T-INV3; Audit log D17)",
    async (role) => {
      await seedSignedIn(JANE_OID, { upn: KEY, roles: [role] });
      for (const caller of ["admin", "teamAdminA"] as const) {
        signInAs(caller);
        const before = await nonAuditItems();
        await expectError(await acceptJane(), 409, "PRIVILEGED_TARGET");
        expect(await nonAuditItems()).toEqual(before);
      }
      expect(await acceptRecords()).toEqual([]);
      const denied = await deniedToday();
      expect(denied.map((r) => r.actor).sort()).toEqual(
        [CALLERS.admin.oid, CALLERS.teamAdminA.oid].sort(),
      );
      for (const r of denied) {
        expect(r).toMatchObject({
          action: "affiliation.invite.accept",
          result: "denied",
          category: "security",
        });
      }
    },
  );

  it.each(["internal-admin", "internal-org-admin"] as const)(
    "a target granted %s in the app is 409 PRIVILEGED_TARGET, no write, one denied record (T-INV3; Audit log D17)",
    async (role) => {
      ok(await grantRole({ oid: JANE_OID, role, reason: "cover" }, seedCtx()));
      const before = await nonAuditItems();
      await expectError(await acceptJane(), 409, "PRIVILEGED_TARGET");
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(JANE_OID)).toBeNull();
      expect(await acceptRecords()).toEqual([]);
      const denied = await deniedToday();
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        action: "affiliation.invite.accept",
        result: "denied",
        actor: CALLERS.admin.oid,
      });
    },
  );
});

// D-TM2d (Accept a pending invite -> the accept target for each role), T-TM2,
// T-R4-1: ONE predicate decides bindability - named by the invite key, in the
// invite's tenant, a person (authMethod "master" is a non-person) - and it is
// refused first, for every role, with 404 and exactly one denied record.
// T-INV3 (409 PRIVILEGED_TARGET) and T-INV6 stay as asserted above.
describe("D-TM2d - the shared bindable predicate is refused first with 404, for every role (T-TM2, T-R4-1)", () => {
  const NOT_NAMED_OID = PEOPLE.bob.oid;
  const FOREIGN = "00000000-0000-4000-8000-0000000003f5";
  const MASTER = "00000000-0000-4000-8000-0000000003f6";
  // The master user: same tenant, named by the key, but authMethod "master".
  const seedMaster = async (oid: string, upn: string) => {
    await seedSignedIn(oid, { upn, email: upn });
    await putRaw({
      PK: `IDENT#${oid}`,
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: `IDENT#${oid}`,
      oid,
      tid: "11111111-1111-4111-8111-111111111111",
      upn,
      email: upn,
      displayName: "Master",
      lastSignInAt: "2026-01-01T00:00:00.000Z",
      lastSeenRoles: ["internal-viewer"],
      authMethod: "master",
      version: 1,
    });
  };
  const CLASSES = [
    [
      "key not named (a directory member with a different email)",
      NOT_NAMED_OID,
      async () =>
        seedSignedIn(NOT_NAMED_OID, {
          upn: "bob@company.com",
          email: "bob@company.com",
        }),
    ],
    [
      "another tenant (named by the key)",
      FOREIGN,
      async () => seedSignedIn(FOREIGN, { upn: KEY, tid: FOREIGN_TENANT }),
    ],
    [
      "a non-person (authMethod master naming the key)",
      MASTER,
      async () => seedMaster(MASTER, KEY),
    ],
  ] as const;

  it.each(
    ALLOWED.flatMap((caller) =>
      CLASSES.map(([name, oid, seed]) => [caller, name, oid, seed] as const),
    ),
  )(
    "%s naming %s: 404 NOT_FOUND, one denied record, nothing written, the invite stays pending (D-TM2d)",
    async (caller, _name, oid, seed) => {
      await seed();
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", KEY, { oid, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(oid)).toBeNull();
      expect(await listPendingFor([KEY])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
    },
  );

  it.each(ALLOWED)(
    "%s naming a non-person that is also a member: 404, not 409 ALREADY_AFFILIATED - the predicate is checked before affiliation (D-TM2d order)",
    async (caller) => {
      await seedMaster(MASTER, KEY);
      await seedMember(MASTER, "team-c");
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", KEY, { oid: MASTER, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(MASTER)).toMatchObject({ teamId: "team-c" });
      expect(await listPendingFor([KEY])).toHaveLength(1);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
    },
  );

  // D-TM2d (a Lead's target must be unaffiliated, learns nothing of
  // membership), T-TM1, T-R4-1: the Lead's affiliated-target branch is the
  // only guard once the candidate scan is gone.
  it.each(["teamAdminA", "deptAdminEng"] as const)(
    "%s naming a bindable target who is a member of another team: the same 404 body as a missing key, one denied NOT_FOUND, nothing written, the invite still pending (D-TM2d, T-R4-1)",
    async (caller) => {
      signInAs(caller);
      const missing = await expectError(
        await acceptJane("team-a", NOBODY),
        404,
        "NOT_FOUND",
      );
      resetDeniedAudit();
      await seedMember(JANE_OID, "team-c");
      const before = await nonAuditItems();
      const refused = await expectError(await acceptJane(), 404, "NOT_FOUND");
      expectSameBody(missing, refused, "team-c", "jane", "member");
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(JANE_OID)).toMatchObject({ teamId: "team-c" });
      expect(await listPendingFor([KEY])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
    },
  );
});

describe("T-INV4 - a stale or replayed accept binds once", () => {
  it.each(["admin", "teamAdminA"] as const)(
    "%s: a second accept of the same invite is 409 CONFLICT; one affiliation, one accept record",
    async (caller) => {
      signInAs(caller);
      await expectData(await acceptJane(), [200, 201]);
      await expectError(await acceptJane(), 409, "CONFLICT");
      expect(await affiliationOf(JANE_OID)).toMatchObject({ version: 1 });
      expect(await acceptRecords()).toHaveLength(1);
    },
  );
});

describe("T-INV4 - concurrent accepts", () => {
  it("two accepts of the same invite in flight bind once: one 201, one 409 CONFLICT; one affiliation, one accept record (T-INV4)", async () => {
    const [a, b] = await Promise.all([acceptJane(), acceptJane()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    await expectError(loser, 409, "CONFLICT");
    expect(await affiliationOf(JANE_OID)).toMatchObject({ version: 1 });
    expect(await listPendingFor([KEY])).toEqual([]);
    expect(await acceptRecords()).toHaveLength(1);
  });
});

describe("T-INV5 - no probing of keys or teams", () => {
  it("an unknown key, a key pending for another team, and a pending admin scope all answer the same 404 body", async () => {
    await seedInvite("other@example.com", "team-b");
    await seedAdminScopeInvite("scope@example.com", "team", "team-a");
    await seedSignedIn(OTHER_OID, { upn: "other@example.com" });
    const unknown = await expectError(
      await acceptJane("team-a", "nobody@example.com"),
      404,
      "NOT_FOUND",
    );
    const anotherTeam = await expectError(
      await accept("team-a", "other@example.com", {
        oid: OTHER_OID,
        reason: REASON,
      }),
      404,
      "NOT_FOUND",
    );
    const scopeOnly = await expectError(
      await acceptJane("team-a", "scope@example.com"),
      404,
      "NOT_FOUND",
    );
    expectSameBody(unknown, anotherTeam, "nobody", "other@", "team-b");
    expectSameBody(unknown, scopeOnly, "scope@", "nobody");
    expect(await listPendingFor(["scope@example.com"])).toHaveLength(1);
    expect(await listPendingFor(["other@example.com"])).toHaveLength(1);
    expect(await affiliationOf(OTHER_OID)).toBeNull();
    expect(await acceptRecords()).toEqual([]);
  });
});

describe("T-INV6 - accept never overrides existing membership", () => {
  it("an SSO-sourced affiliation is 409 MANAGED_BY_SSO; nothing is written and the invite stays", async () => {
    await seedSsoAffiliation(JANE_OID, "team-c");
    const before = await nonAuditItems();
    await expectError(await acceptJane(), 409, "MANAGED_BY_SSO");
    expect(await nonAuditItems()).toEqual(before);
    expect(await acceptRecords()).toEqual([]);
  });

  it("a target already in a team is 409 ALREADY_AFFILIATED; nothing is written and the invite stays", async () => {
    await seedMember(JANE_OID, "team-c");
    const before = await nonAuditItems();
    await expectError(await acceptJane(), 409, "ALREADY_AFFILIATED");
    expect(await nonAuditItems()).toEqual(before);
    expect(await affiliationOf(JANE_OID)).toMatchObject({ teamId: "team-c" });
    expect(await listPendingFor([KEY])).toHaveLength(1);
    expect(await acceptRecords()).toEqual([]);
  });
});

// Source: Access Control - "Placing a person by hand" (**Approve and add** is
// the accept route, "the accept route is not changed"; a preselection never
// widens either set), T-IV1, T-IV4 (INV1's refusals stay: the T-INV2, T-INV3,
// T-INV4 and T-INV6 describes above run unchanged), T-IV7 (Approve and add
// uses the app-team routes, which import nothing from `lib/litellm`: zero
// calls on the fake LiteLLM, and a structure test on the imports).
describe("Approve and add - the same route, no LiteLLM (T-IV1, T-IV7)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["admin", "orgAdmin", "teamAdminA", "deptAdminEng"] as const)(
    "%s accepting makes zero calls on the fake LiteLLM and binds the person (T-IV7)",
    async (caller) => {
      await seedLiteLLMConnection();
      const fake = installLiteLLM([{ id: LL_USER, email: KEY }]);
      await linkIdentityToLiteLLMUser(JANE_OID, LL_USER);
      signInAs(caller);
      await expectData(await acceptJane(), [200, 201]);
      expect(await affiliationOf(JANE_OID)).toMatchObject({ teamId: "team-a" });
      expect(fake.calls).toEqual([]);
    },
  );

  it.each(["teamAdminA", "deptAdminEng"] as const)(
    "%s naming an identity that is linked to the LiteLLM user with the key's email but is not a server candidate is the same 404, one denied NOT_FOUND record, and still no LiteLLM call (T-IV1: the link never widens the set)",
    async (caller) => {
      await seedLiteLLMConnection();
      const fake = installLiteLLM([{ id: LL_USER, email: KEY }]);
      await seedSignedIn(OTHER_OID, {
        upn: "other@company.com",
        email: "other@company.com",
      });
      await linkIdentityToLiteLLMUser(OTHER_OID, LL_USER);
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", KEY, { oid: OTHER_OID, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
      expect(fake.calls).toEqual([]);
    },
  );

  // T-IV7, "a structure test on the imports": nothing the two app-team routes
  // reach through `@/` or relative imports comes from lib/litellm.
  it("neither the add-member route nor the accept route reaches lib/litellm through its imports (T-IV7)", () => {
    const root = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../../../..",
    );
    const entries = [
      join(root, "app/api/teams/[id]/members/route.ts"),
      join(root, "app/api/teams/[id]/members/pending/[key]/accept/route.ts"),
      join(root, "lib/api/invite-accept.ts"),
    ];
    const resolveFile = (from: string, spec: string): string | null => {
      const base = spec.startsWith("@/")
        ? join(root, spec.slice(2))
        : spec.startsWith(".")
          ? resolve(dirname(from), spec)
          : null;
      if (base === null) return null;
      for (const c of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
        if (existsSync(c)) return c;
      }
      return null;
    };
    const seen = new Set<string>();
    const offenders: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(
        /(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
      )) {
        const spec = m[1] ?? "";
        const target = resolveFile(file, spec);
        if (
          /(^|\/)lib\/litellm(\/|$)/.test(spec) ||
          target?.includes("/lib/litellm/")
        ) {
          offenders.push(`${file.replace(root, "")} -> ${spec}`);
        } else if (target) visit(target);
      }
    };
    entries.forEach(visit);
    expect(seen.size).toBeGreaterThan(entries.length);
    expect(offenders).toEqual([]);
  });
});
// ---------------------------------------------------------------------------
// Approve without a sign-in (unit AP1). Source: docs/specs/2026-11-10-access-
// control.md - "Approve without a sign-in" (D-AP-1 to D-AP-7), the test table
// T-AP1 to T-AP4, T-AP7 (accept with a local: oid), T-AP8 (the link step) and
// threats T-AP-T1 (the server decides), T-AP-T4 (a replay or a race writes one
// person), T-AP-T5 (one audit record). The 401, 403-before-parsing and no-store
// cases of every role stay in the shared route-contract suite; the complete
// role and refusal tables of T-AP2 are here because they are security cases.
// "No person matches the key" in these cases: nobody is seeded under NEW.
// ---------------------------------------------------------------------------
const NEW = "newhire@example.com";
const approve = (
  over: Record<string, unknown> = {},
  team = "team-a",
  key = NEW,
) => accept(team, key, { withoutSignIn: true, ...over });

// One `denied` security record for this request (D-AP-5; Audit log D17); the
// key and the email never appear in it.
// D-AP-5: its `code` equals the response's error code.
async function expectOneDeniedRecord(
  actor: string,
  code: string,
  leaks: string[] = [NEW],
) {
  const denied = await deniedToday();
  expect(denied).toHaveLength(1);
  expect(denied[0]).toMatchObject({
    action: "affiliation.invite.accept",
    result: "denied",
    category: "security",
    code,
    actor,
  });
  for (const leak of leaks) {
    expect(JSON.stringify(denied[0])).not.toContain(leak);
  }
}

describe("Approve without a sign-in - the write (T-AP1; D-AP-1, D-AP-6, T-AP-T5)", () => {
  beforeEach(async () => {
    await seedInvite(NEW, "team-a");
  });

  it.each(ALLOWED)(
    "%s approves: 201 with the affiliation, the invite gone, a no-sign-in record without any credential, the identity without lastSignInAt, the UPN reservation, and one accept record with personCreated (T-AP1)",
    async (caller) => {
      signInAs(caller);
      const data = await expectData<Member>(
        await approve({ displayName: "New Hire", reason: REASON }),
        [201],
      );
      expect(data).toMatchObject({
        teamId: "team-a",
        source: "ui",
        version: 1,
      });
      expect(data.oid).toMatch(/^local:/);
      const oid = data.oid;
      expect(await listPendingFor([NEW])).toEqual([]);

      const user = await readUserRecord(NEW);
      expect(user).toMatchObject({
        email: NEW,
        oid,
        tid: "local",
        displayName: "New Hire",
        status: "no-sign-in",
        sso: { expectedUpn: NEW },
      });
      for (const field of CREDENTIAL_FIELDS) {
        expect(user).not.toHaveProperty(field);
      }
      const identity = await readIdentityMeta(oid);
      expect(identity).toMatchObject({
        oid,
        tid: "local",
        email: NEW,
        displayName: "New Hire",
      });
      expect(identity).not.toHaveProperty("lastSignInAt");
      expect(await readUpnReservation(NEW)).toMatchObject({ email: NEW });
      expect(await affiliationOf(oid)).toMatchObject({
        teamId: "team-a",
        source: "ui",
      });

      const records = await acceptRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "affiliation.invite.accept",
        result: "success",
        actor: CALLERS[caller].oid,
        teamId: "team-a",
        target: { type: "identity", id: oid },
        after: { emailOrUpn: NEW, personCreated: true, reason: REASON },
      });
      expect(await deniedToday()).toEqual([]);
    },
  );

  it("the display name defaults to the key, and the record grants nothing: no role, no scope (D-AP-4, D-AP-1)", async () => {
    const data = await expectData<Member>(await approve(), [201]);
    expect(await readUserRecord(NEW)).toMatchObject({ displayName: NEW });
    expect(await readIdentityMeta(data.oid)).toMatchObject({
      displayName: NEW,
      lastSeenRoles: [],
    });
  });

  it("without a reason the accept record carries none (T-TM2 unchanged)", async () => {
    await expectData(await approve(), [201]);
    const records = await acceptRecords();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toContain('"reason"');
  });

  it.each([
    ["withoutSignIn false", { withoutSignIn: false }],
    ["an empty displayName", { displayName: "" }],
    ["a displayName over 200 characters", { displayName: "d".repeat(201) }],
    ["an extra key", { teamId: "team-a" }],
  ])(
    "400 BAD_REQUEST for %s; nothing written and the invite stays (D-AP-4)",
    async (_n, over) => {
      const before = await nonAuditItems();
      await expectError(await approve(over), 400, "BAD_REQUEST");
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
    },
  );
});

describe("Approve without a sign-in - refusals, the complete table (T-AP2; D-AP-5)", () => {
  beforeEach(async () => {
    await seedInvite(NEW, "team-a");
  });

  it.each(REFUSED)(
    "%s (no accept permission) gets 403 FORBIDDEN before the body is parsed, even for a body that would be 400; nothing written, one denied record without the key (T-AP2)",
    async (caller) => {
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await approve({ oid: JANE_OID, reason: 7 }),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "FORBIDDEN",
        forbiddenRaw: [NEW],
      });
    },
  );

  it.each([
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
    ["admin", "no-such-team"],
  ] as const)(
    "%s approving for %s (out of scope, or a team that does not exist) gets the same 404 as a missing key, one denied NOT_FOUND record, nothing written (T-AP2; T-INV5)",
    async (caller, team) => {
      const key = `oos-${team}@example.com`;
      await seedInvite(key, "team-b");
      signInAs(caller);
      const before = await nonAuditItems();
      const refused = await expectError(
        await approve({}, team, key),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
        forbiddenRaw: [key],
      });
      signInAs("admin");
      const missing = await expectError(
        await approve({}, "team-a", "nobody@example.com"),
        404,
        "NOT_FOUND",
      );
      expectSameBody(refused, missing, team, "nobody", "oos-");
    },
  );

  // The session carries the sign-in email; the UPN is on the caller's own
  // identity record, so both are compared, lower-cased.
  it.each(
    (["teamAdminA", "deptAdminEng", "orgAdmin", "admin"] as const).flatMap(
      (caller) =>
        [
          [caller, "email", false],
          [caller, "email in upper case", true],
        ] as const,
    ),
  )(
    "%s approving their own key (sign-in %s) is 403 FORBIDDEN before any invite is read: no invite exists for it, nothing written, one denied record (T-AP2, T-INV2)",
    async (caller, _variant, upper) => {
      signInAs(caller);
      const own = CALLERS[caller].email;
      const before = await nonAuditItems();
      await expectError(
        await approve({}, "team-a", upper ? own.toUpperCase() : own),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDeniedRecord(CALLERS[caller].oid, "FORBIDDEN", [own]);
    },
  );

  it.each(["teamAdminA", "admin"] as const)(
    "%s approving the key that is their own UPN (read from their identity record, any case) is 403 FORBIDDEN; the invite stays, nothing written, one denied record (T-AP2, T-INV2)",
    async (caller) => {
      const me = CALLERS[caller];
      const upn = `${caller}.own@company.example`;
      await seedSignedIn(me.oid, {
        upn,
        email: me.email,
        roles: [...me.roles],
      });
      await seedInvite(upn, "team-a");
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await approve({}, "team-a", upn.toUpperCase()),
        403,
        "FORBIDDEN",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await listPendingFor([upn])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDeniedRecord(me.oid, "FORBIDDEN", [upn]);
    },
  );

  it.each(ALLOWED)(
    "%s sending oid together with withoutSignIn gets 400 BAD_REQUEST, nothing written, the invite stays, one denied record (T-AP2; D-AP-4)",
    async (caller) => {
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(await approve({ oid: JANE_OID }), 400, "BAD_REQUEST");
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDeniedRecord(CALLERS[caller].oid, "BAD_REQUEST");
    },
  );

  it.each([
    ["an unknown key", "nobody@example.com"],
    ["a key with only a pending admin scope", "scope@example.com"],
    ["a key pending for another team", "other-team@example.com"],
  ])(
    "approving %s is the same 404 body as any other missing key, one denied record each, nothing written (T-AP2; T-INV5)",
    async (_n, key) => {
      await seedAdminScopeInvite("scope@example.com", "team", "team-a");
      await seedInvite("other-team@example.com", "team-b");
      const before = await nonAuditItems();
      const res = await expectError(
        await approve({}, "team-a", key),
        404,
        "NOT_FOUND",
      );
      // Audit log D17 keeps one denied record per actor and action per
      // minute; reset it so each refusal's own record is counted.
      resetDeniedAudit();
      const never = await expectError(
        await approve({}, "team-a", "never-seen@example.com"),
        404,
        "NOT_FOUND",
      );
      expectSameBody(res, never, "scope@", "other-team", "never-seen");
      expect(await nonAuditItems()).toEqual(before);
      expect(await acceptRecords()).toEqual([]);
      const denied = await deniedToday();
      expect(denied).toHaveLength(2);
      // D-AP-5: each record's code equals the response's error code.
      for (const record of denied) {
        expect(record).toMatchObject({ code: "NOT_FOUND" });
      }
    },
  );

  it.each(["admin", "teamAdminA"] as const)(
    "%s: a replay is 409 CONFLICT, one person and one accept record remain, the replay has one denied record (T-AP2; T-AP-T4)",
    async (caller) => {
      signInAs(caller);
      const first = await expectData<Member>(await approve(), [201]);
      expect(await deniedToday()).toEqual([]);
      const before = await nonAuditItems();
      await expectError(await approve(), 409, "CONFLICT");
      expect(await nonAuditItems()).toEqual(before);
      expect(await localIdentitiesWithEmail(NEW)).toHaveLength(1);
      expect(await affiliationOf(first.oid)).toMatchObject({ version: 1 });
      expect(await acceptRecords()).toHaveLength(1);
      await expectOneDeniedRecord(CALLERS[caller].oid, "CONFLICT");
    },
  );
});

// T-AP3, T-AP-T1: the server reads again on every withoutSignIn request.
describe("Approve without a sign-in - the server decides (T-AP3; D-AP-4, T-AP-T1)", () => {
  const MATCHING = [
    [
      "an Entra identity whose UPN is the key",
      async () => {
        await seedSignedIn(OTHER_OID, { upn: NEW });
        return OTHER_OID;
      },
    ],
    [
      "an Entra identity whose stored email is the key",
      async () => {
        await seedSignedIn(OTHER_OID, {
          upn: "other@company.com",
          email: NEW,
        });
        return OTHER_OID;
      },
    ],
    [
      "a local: password user with the key as sign-in email",
      async () =>
        ok(
          await createPasswordUser(
            { email: NEW, displayName: "Pw" },
            seedCtx(),
          ),
        ).user.oid,
    ],
    [
      "a local: person without a sign-in with the key as sign-in email",
      async () => seedNoSignInPerson(NEW),
    ],
  ] as const;

  beforeEach(async () => {
    await seedInvite(NEW, "team-a");
  });

  it.each(
    MATCHING.flatMap(([name, seed]) =>
      (["admin", "teamAdminA"] as const).map(
        (caller) => [name, caller, seed] as const,
      ),
    ),
  )(
    "%s, unaffiliated, %s asks withoutSignIn: 409 CONFLICT telling the caller to open Approve again; nothing written, the invite stays, one denied record (T-AP3)",
    async (_name, caller, seed) => {
      await seed();
      signInAs(caller);
      const before = await nonAuditItems();
      const res = await expectError(await approve(), 409, "CONFLICT");
      expect(res.error.message).toContain("This person now has a record");
      expect(await nonAuditItems()).toEqual(before);
      expect(await listPendingFor([NEW])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDeniedRecord(CALLERS[caller].oid, "CONFLICT");
    },
  );

  it.each(MATCHING)(
    "%s, already in team-c: ALREADY_AFFILIATED naming team C for an admin and 'another team' for a lead of team-a; nothing written (T-AP3, T-TM4)",
    async (_name, seed) => {
      const oid = await seed();
      await seedMember(oid, "team-c");
      const before = await nonAuditItems();
      signInAs("admin");
      const named = await expectError(
        await approve(),
        409,
        "ALREADY_AFFILIATED",
      );
      expect(named.error.message).toMatch(/belongs to C\b/);
      signInAs("teamAdminA");
      const hidden = await expectError(
        await approve(),
        409,
        "ALREADY_AFFILIATED",
      );
      expect(hidden.error.message).toContain("another team");
      expect(hidden.error.message).not.toMatch(/\bC\b/);
      expect(await nonAuditItems()).toEqual(before);
      expect(await listPendingFor([NEW])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      const denied = await deniedToday();
      expect(denied).toHaveLength(2);
      // D-AP-5: each record's code equals the response's error code.
      for (const record of denied) {
        expect(record).toMatchObject({ code: "ALREADY_AFFILIATED" });
      }
    },
  );

  it("an Entra identity of another tenant with the key as its UPN is not a match: the approve writes the person (T-AP3; D-TM2d predicate)", async () => {
    await seedSignedIn(OTHER_OID, { upn: NEW, tid: FOREIGN_TENANT });
    await expectData(await approve(), [201]);
    expect(await localIdentitiesWithEmail(NEW)).toHaveLength(1);
  });
});

// T-AP4, T-AP-T4: collisions write nothing, a race writes one person.
describe("Approve without a sign-in - collisions and races (T-AP4; D-AP-5, D-AP-6, T-AP-T4)", () => {
  beforeEach(async () => {
    await seedInvite(NEW, "team-a");
  });

  const COLLISIONS = [
    [
      "another identity's usage identity",
      async () =>
        ok(
          await putIdentityLink(
            {
              oid: PEOPLE.bob.oid,
              usageIdentities: [NEW],
              aliases: [],
              version: null,
            },
            seedCtx(),
          ),
        ),
    ],
    [
      "another identity's alias",
      async () =>
        ok(
          await putIdentityLink(
            {
              oid: PEOPLE.bob.oid,
              usageIdentities: [],
              aliases: [NEW],
              version: null,
            },
            seedCtx(),
          ),
        ),
    ],
    [
      "a reserved expected UPN of another user",
      async () =>
        ok(
          await createPasswordUser(
            {
              email: "other.person@example.com",
              displayName: "Other",
              sso: { expectedUpn: NEW },
            },
            seedCtx(),
          ),
        ),
    ],
  ] as const;

  it.each(
    COLLISIONS.flatMap(([name, seed]) =>
      (["admin", "teamAdminA"] as const).map(
        (caller) => [name, caller, seed] as const,
      ),
    ),
  )(
    "a key that is %s: %s gets 409 CONFLICT, nothing written, the invite stays, no person, one denied record (T-AP4)",
    async (_name, caller, seed) => {
      await seed();
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(await approve(), 409, "CONFLICT");
      expect(await nonAuditItems()).toEqual(before);
      expect(await listPendingFor([NEW])).toHaveLength(1);
      expect(await localIdentitiesWithEmail(NEW)).toEqual([]);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDeniedRecord(CALLERS[caller].oid, "CONFLICT");
    },
  );

  it("two approves in flight create one person: one 201, one 409 CONFLICT; one record, one identity, one affiliation, one accept record (T-AP4; T-AP-T4)", async () => {
    const [a, b] = await Promise.all([approve(), approve()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    await expectError(a.status === 409 ? a : b, 409, "CONFLICT");
    const identities = await localIdentitiesWithEmail(NEW);
    expect(identities).toHaveLength(1);
    expect(await affiliationOf(String(identities[0]?.oid))).toMatchObject({
      version: 1,
    });
    expect(await readUserRecord(NEW)).toMatchObject({
      oid: identities[0]?.oid,
    });
    expect(await listPendingFor([NEW])).toEqual([]);
    expect(await acceptRecords()).toHaveLength(1);
    // D-AP-5: the loser's one denied record carries the 409's code.
    const denied = await deniedToday();
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ code: "CONFLICT" });
  });
});

// T-AP8 (server part): the link from PENDING#{email} is the first-sign-in
// function; no LiteLLM call; a failure never fails the approve (D-AP-6).
describe("Approve without a sign-in - the link step (T-AP8; D-AP-6)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const placeholder = (key: string, litellmUserId: string) =>
    putRaw({
      PK: `PENDING#${key}`,
      SK: "LITELLMLINK",
      gsi1pk: "PENDINGLITELLMLINKS",
      gsi1sk: `PENDING#${key}`,
      emailOrOid: key,
      litellmUserId,
      source: "sync",
      version: 1,
      createdAt: "2026-11-14T09:00:00.000Z",
      createdBy: "system",
      lastValidatedAt: "2026-11-14T09:00:00.000Z",
    });
  beforeEach(async () => {
    await seedInvite(NEW, "team-a");
    await seedLiteLLMConnection();
  });

  it.each(["admin", "teamAdminA"] as const)(
    "%s approving links the person to the pending LiteLLM user: link and claim under the new id, the placeholder gone, zero calls on the fake LiteLLM (T-AP8)",
    async (caller) => {
      const fake = installLiteLLM([{ id: LL_USER, email: NEW }]);
      await placeholder(NEW, "lu-newhire");
      signInAs(caller);
      const data = await expectData<Member>(await approve(), [201]);
      expect(fake.calls).toEqual([]);
      expect(await getIdentityLink(data.oid)).toMatchObject({
        litellmUserId: "lu-newhire",
      });
      expect(await getLiteLLMUserOwner("lu-newhire")).toBe(data.oid);
      expect(await getPendingLiteLLMLink(NEW)).toBeNull();
    },
  );

  it("a refused link (the LiteLLM user belongs to another identity) leaves the placeholder and does not fail the approve: 201, the person and the membership exist (T-AP8)", async () => {
    const fake = installLiteLLM([{ id: LL_USER, email: NEW }]);
    ok(
      await writeLiteLLMUserLink(
        {
          oid: "oid-someone-else",
          version: null,
          write: { kind: "set", litellmUserId: "lu-taken", mode: "sync" },
        },
        seedCtx(),
      ),
    );
    await placeholder(NEW, "lu-taken");
    const data = await expectData<Member>(await approve(), [201]);
    expect(fake.calls).toEqual([]);
    expect(await getIdentityLink(data.oid)).toBeNull();
    expect(await getLiteLLMUserOwner("lu-taken")).toBe("oid-someone-else");
    expect(await getPendingLiteLLMLink(NEW)).not.toBeNull();
    expect(await affiliationOf(data.oid)).toMatchObject({ teamId: "team-a" });
    expect(await acceptRecords()).toHaveLength(1);
  });
});

// T-AP7 (accept part), D-AP-3: a local: candidate is accepted by its oid with
// every refusal of the oid body; no person is created.
describe("Approve - accept with the oid of a local: candidate (T-AP7; D-AP-3, T-INV3, D-TM2d)", () => {
  const LK = "local.person@example.com";
  const PASSWORD_USER = async () =>
    ok(await createPasswordUser({ email: LK, displayName: "Pw" }, seedCtx()))
      .user.oid;
  const NO_SIGN_IN = async () => seedNoSignInPerson(LK);

  beforeEach(async () => {
    await seedInvite(LK, "team-a");
  });

  it.each([
    ["a password user", "teamAdminA", "configured", PASSWORD_USER],
    ["a password user", "admin", "none", PASSWORD_USER],
    ["a person without a sign-in", "teamAdminA", "none", NO_SIGN_IN],
    ["a person without a sign-in", "admin", "configured", NO_SIGN_IN],
  ] as const)(
    "%s named by oid, %s accepting, Entra tenant %s: 201 under that oid, the invite gone, no second person and no personCreated (T-AP7)",
    async (_name, caller, tenantState, seed) => {
      const oid = await seed();
      if (tenantState === "none") tenant.issuer = undefined;
      signInAs(caller);
      const data = await expectData<Member>(
        await accept("team-a", LK, { oid, reason: REASON }),
        [201],
      );
      expect(data).toMatchObject({ oid, teamId: "team-a", source: "ui" });
      expect(await affiliationOf(oid)).toMatchObject({ teamId: "team-a" });
      expect(await listPendingFor([LK])).toEqual([]);
      expect(await localIdentitiesWithEmail(LK)).toHaveLength(1);
      const records = await acceptRecords();
      expect(records).toHaveLength(1);
      expect(JSON.stringify(records[0])).not.toContain('"personCreated":true');
    },
  );

  it.each(["admin", "teamAdminA"] as const)(
    "%s naming a local: candidate who holds internal-admin gets 409 PRIVILEGED_TARGET, nothing written, one denied record (T-AP7; T-INV3)",
    async (caller) => {
      const oid = await NO_SIGN_IN();
      ok(
        await grantRole(
          { oid, role: "internal-admin", reason: "cover" },
          seedCtx(),
        ),
      );
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", LK, { oid, reason: REASON }),
        409,
        "PRIVILEGED_TARGET",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(oid)).toBeNull();
      expect(await acceptRecords()).toEqual([]);
      expect(await deniedToday()).toHaveLength(1);
    },
  );

  const NOT_CANDIDATES = [
    [
      "another sign-in email",
      () => seedNoSignInPerson("someone.else@example.com"),
    ],
    [
      "an sso-bound user record",
      () => seedNoSignInPerson(LK, { status: "sso-bound" }),
    ],
    [
      "the master user",
      () =>
        seedNoSignInPerson(LK, {
          authMethod: "master",
          withoutUserRecord: true,
        }),
    ],
    [
      "a dev login",
      () =>
        seedNoSignInPerson(LK, {
          authMethod: "local",
          withoutUserRecord: true,
        }),
    ],
  ] as const;
  it.each(
    NOT_CANDIDATES.flatMap(([name, seed]) =>
      (["admin", "teamAdminA"] as const).map(
        (caller) => [name, caller, seed] as const,
      ),
    ),
  )(
    "naming a local: identity with %s is the same 404 for %s, one denied NOT_FOUND record, nothing written, the invite stays (T-AP7; D-TM2d)",
    async (_name, caller, seed) => {
      const oid = await seed();
      signInAs(caller);
      const before = await nonAuditItems();
      await expectError(
        await accept("team-a", LK, { oid, reason: REASON }),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(before);
      expect(await affiliationOf(oid)).toBeNull();
      expect(await listPendingFor([LK])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
      });
    },
  );

  it("a lead naming an affiliated local: candidate gets the 404 of a missing key; an admin gets 409 ALREADY_AFFILIATED (T-AP7; T-INV6, D-TM2d)", async () => {
    const oid = await NO_SIGN_IN();
    await seedMember(oid, "team-c");
    const before = await nonAuditItems();
    signInAs("teamAdminA");
    const lead = await expectError(
      await accept("team-a", LK, { oid, reason: REASON }),
      404,
      "NOT_FOUND",
    );
    const missing = await expectError(
      await accept("team-a", NOBODY, { oid, reason: REASON }),
      404,
      "NOT_FOUND",
    );
    expectSameBody(lead, missing, "team-c", LK);
    signInAs("admin");
    await expectError(
      await accept("team-a", LK, { oid, reason: REASON }),
      409,
      "ALREADY_AFFILIATED",
    );
    expect(await nonAuditItems()).toEqual(before);
    expect(await listPendingFor([LK])).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Approve a person the app already holds (unit AP2). Source: docs/specs/
// 2026-11-10-access-control.md - "Approve a person the app already holds (unit
// AP2, 2026-12-01)": D-AP2-1 (a user record not sso-bound is a match), D-AP2-2
// (the identity record is restored in the approve), D-AP2-3 (the refusal
// table, no catch-all), D-AP2-4 (`reason` on the denied record), D-AP2-5
// (unchanged); threats T-APH-T1 to T-APH-T3; tests T-APH-1 to T-APH-6 (the
// dialog, T-APH-7, and the e2e, T-APH-8, are other files). The step-one
// reproduction (a user record with no identity record, a created empty team)
// is T-APH-1 here. "Held" = the app holds a user record keyed by the key and
// no identity record (a password user created before unit UP2).
// ---------------------------------------------------------------------------
const HELD = "imported.person@example.com";
const HELD_NAME = "Imported Person";
const OTHER_ADDRESS = "someone.else@example.com";
const OTHER_NAME = "Holder Of The Record";
const CATCH_ALL = "The resource changed or conflicts";
// D-AP2-3: each refusal's sentence, shown as sent.
const SENTENCES = {
  "invite-changed": "This invite changed. Close and open Approve again.",
  "now-matches": "This person now has a record. Open Approve again.",
  "upn-reserved":
    "This address is reserved as another user's single sign-on name. Ask an administrator.",
  "usage-key-claimed":
    "This address is already linked to another person's usage. Ask an administrator.",
  "sso-bound-other-address":
    "This person signs in with single sign-on under another address. Add them with that address.",
  replay: "This person is already a member of this team.",
} as const;
type RefusalReason = keyof typeof SENTENCES;
type StoredItem = Record<string, unknown>;

const approveOid = (oid: string, key = HELD, team = "team-a") =>
  accept(team, key, { oid, reason: REASON });

async function createdEmptyTeam(): Promise<string> {
  const team = ok(
    await createAppTeam(
      {
        name: "Imported team",
        departmentId: "dept-eng",
        departmentName: "Engineering",
      },
      seedCtx(),
    ),
  );
  return team.teamId;
}

const candidateRows = async (team: string, key: string) =>
  (
    await expectData<{ items: StoredItem[] }>(
      await invoke(candidatesGET, {
        method: "GET",
        path: candidatesPath(team, key),
        params: { id: team, key },
      }),
    )
  ).items;

const itemKey = (i: StoredItem) => `${String(i.PK)}|${String(i.SK)}`;
function diffItems(before: StoredItem[], after: StoredItem[]) {
  const b = new Map(before.map((i) => [itemKey(i), i]));
  const a = new Map(after.map((i) => [itemKey(i), i]));
  return {
    added: [...a.keys()].filter((k) => !b.has(k)).sort(),
    removed: [...b.keys()].filter((k) => !a.has(k)).sort(),
    changed: [...a.keys()]
      .filter((k) => b.has(k) && !isDeepStrictEqual(b.get(k), a.get(k)))
      .sort(),
  };
}

const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// T-APH-T1, T-APH-6: no sentence and no denied record names an address other
// than the invite key, or any of the `forbidden` names, ids and addresses.
function expectNamesNobodyElse(
  texts: string[],
  key: string,
  forbidden: string[],
) {
  for (const text of texts) {
    for (const address of text.match(ADDRESS) ?? []) {
      expect(address.toLowerCase()).toBe(key);
    }
    for (const word of forbidden) expect(text).not.toContain(word);
  }
}

// The refusal as the user sees it and as the audit log keeps it (D-AP2-3,
// D-AP2-4, T-APH-5, T-APH-6): the code, the exact sentence (never the catch-all),
// nothing written, one denied record with its `reason`, and nobody else named.
async function expectRefusal(args: {
  res: Response;
  reason: RefusalReason;
  actor: string;
  key: string;
  forbidden?: string[];
  stored?: StoredItem[];
  // Success records the test itself wrote before the refused call; the refusal
  // must add none (default: none existed).
  acceptRecordsBefore?: number;
}) {
  const { error } = await expectError(args.res, 409, "CONFLICT");
  expect(error.message).toBe(SENTENCES[args.reason]);
  expect(error.message).not.toBe(CATCH_ALL);
  if (args.stored) expect(await nonAuditItems()).toEqual(args.stored);
  expect(await acceptRecords()).toHaveLength(args.acceptRecordsBefore ?? 0);
  const denied = await deniedToday();
  expect(denied).toHaveLength(1);
  expect(denied[0]).toMatchObject({
    action: "affiliation.invite.accept",
    result: "denied",
    category: "security",
    code: "CONFLICT",
    actor: args.actor,
    reason: args.reason,
  });
  expectNamesNobodyElse(
    [JSON.stringify({ error }), JSON.stringify(denied[0])],
    args.key,
    args.forbidden ?? [],
  );
}

// Runs the request with `change` applied between the route's reads and the
// transaction (the seam); returns the response and the stored items right
// after the change, which a refused write must leave as they were.
async function acceptWithChange(
  change: () => Promise<void>,
  send: () => Promise<Response>,
) {
  let stored: StoredItem[] | null = null;
  seam.beforeWrite = async () => {
    await change();
    stored = await nonAuditItems();
  };
  const res = await send();
  // The write was attempted: a refusal found by reading again after it.
  expect(stored).not.toBeNull();
  return { res, stored: stored as unknown as StoredItem[] };
}

const HELD_VARIANTS = [
  [
    "a pending LiteLLM link for the email",
    async () => {
      const oid = await seedRecordWithoutIdentity(HELD, {
        displayName: HELD_NAME,
      });
      ok(
        await createPendingLiteLLMLink(
          {
            emailOrOid: HELD,
            litellmUserId: "ll-user-imported",
            runId: "run-ap2",
          },
          seedCtx(),
        ),
      );
      return oid;
    },
  ],
  [
    "the LiteLLM link already on the local: id",
    async () => {
      const oid = await seedNoSignInPerson(HELD, {
        status: "enabled",
        displayName: HELD_NAME,
      });
      await linkIdentityToLiteLLMUser(oid, "ll-user-imported");
      await removeIdentityRecord(oid);
      return oid;
    },
  ],
] as const;

describe("Approve a person the app already holds - the report (T-APH-1; D-AP2-1, D-AP2-3)", () => {
  it.each(HELD_VARIANTS)(
    "%s, a created empty team: the person is a candidate, withoutSignIn is 409 'now has a record' (reason now-matches, not the catch-all), and approving its oid works (T-APH-1)",
    async (_name, seed) => {
      const teamId = await createdEmptyTeam();
      const oid = await seed();
      await seedInvite(HELD, teamId);
      expect(await candidateRows(teamId, HELD)).toEqual([
        expect.objectContaining({
          oid,
          displayName: HELD_NAME,
          upn: null,
          email: HELD,
          signedIn: false,
        }),
      ]);
      const stored = await nonAuditItems();
      await expectRefusal({
        res: await accept(teamId, HELD, { withoutSignIn: true }),
        reason: "now-matches",
        actor: CALLERS.admin.oid,
        key: HELD,
        stored,
      });
      expect(await localIdentitiesWithEmail(HELD)).toEqual([]);
      // The refusal left exactly one denied record; the approve adds none.
      const deniedBefore = (await deniedToday()).length;
      expect(deniedBefore).toBe(1);
      resetDeniedAudit();
      const data = await expectData<Member>(
        await accept(teamId, HELD, { oid, reason: REASON }),
        [201],
      );
      expect(data).toMatchObject({ oid, teamId, source: "ui", version: 1 });
      expect(await listPendingFor([HELD])).toEqual([]);
      expect(await deniedToday()).toHaveLength(deniedBefore);
    },
  );
});

describe("Approve a person the app already holds - the restore (T-APH-2, T-APH-3; D-AP2-2, T-APH-T2)", () => {
  beforeEach(async () => {
    await seedInvite(HELD, "team-a");
  });

  it.each(ALLOWED)(
    "%s approving the oid of a held person: one transaction writes the identity record under the record's own local: id (as Identity at creation does) and the membership, removes the invite, and nothing else changes; one accept record with identityRestored (T-APH-2, T-APH-3)",
    async (caller) => {
      const oid = await seedRecordWithoutIdentity(HELD, {
        displayName: HELD_NAME,
      });
      const before = await nonAuditItems();
      signInAs(caller);
      const data = await expectData<Member>(await approveOid(oid), [201]);
      expect(data).toMatchObject({
        oid,
        teamId: "team-a",
        source: "ui",
        version: 1,
      });
      // D-AP2-2, T-APH-T2: only the identity record and the membership are
      // added and the invite goes; the user record, its credential fields,
      // status, setup link and reservation are untouched.
      expect(diffItems(before, await nonAuditItems())).toEqual({
        added: [`IDENT#${oid}|AFFILIATION`, `IDENT#${oid}|META`],
        removed: [`PENDING#${HELD}|AFFILIATION`],
        changed: [],
      });
      const identity = await readIdentityMeta(oid);
      expect(identity).toMatchObject({
        gsi1pk: "IDENTS",
        oid,
        tid: "local",
        email: HELD,
        displayName: HELD_NAME,
        authMethod: "password",
        lastSeenRoles: [],
        version: 1,
      });
      expect(identity).not.toHaveProperty("lastSignInAt");
      expect(await localIdentitiesWithEmail(HELD)).toHaveLength(1);
      expect(await affiliationOf(oid)).toMatchObject({
        teamId: "team-a",
        source: "ui",
      });
      const records = await acceptRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "affiliation.invite.accept",
        result: "success",
        actor: CALLERS[caller].oid,
        teamId: "team-a",
        target: { type: "identity", id: oid },
        after: { emailOrUpn: HELD, identityRestored: true, reason: REASON },
      });
      expect(records[0]?.after).not.toHaveProperty("personCreated");
      expect(await deniedToday()).toEqual([]);
    },
  );

  it("the restored person then shows in the People read and in the team's members, never signed in (T-APH-2)", async () => {
    const oid = await seedRecordWithoutIdentity(HELD, {
      displayName: HELD_NAME,
    });
    const listed = async () =>
      (
        await expectData<{ items: StoredItem[] }>(
          await invoke(listIdentitiesGET, {
            method: "GET",
            path: "/api/identities",
          }),
        )
      ).items;
    expect((await listed()).map((i) => i.oid)).not.toContain(oid);
    await expectData(await approveOid(oid), [201]);
    expect(await listed()).toContainEqual(
      expect.objectContaining({ oid, email: HELD, displayName: HELD_NAME }),
    );
    const members = await expectData<{ items: StoredItem[] }>(
      await invoke(membersGET, {
        method: "GET",
        path: "/api/teams/team-a/members",
        params: { id: "team-a" },
      }),
    );
    expect(members.items).toContainEqual(
      expect.objectContaining({
        oid,
        teamId: "team-a",
        displayName: HELD_NAME,
        signedIn: false,
      }),
    );
  });

  it.each(HELD_VARIANTS)(
    "%s: the user record and the reservation are as they were after the restore (T-APH-3; D-AP2-2)",
    async (_name, seed) => {
      const oid = await seed();
      const user = await readUserRecord(HELD);
      const reservation = await readUpnReservation(HELD);
      await expectData(await approveOid(oid), [201]);
      expect(await readUserRecord(HELD)).toEqual(user);
      expect(await readUpnReservation(HELD)).toEqual(reservation);
    },
  );

  it.each(["enabled", "disabled", "no-sign-in"] as const)(
    "a held person whose status is %s is restored the same way and the status stays (D-AP2-1: any status but sso-bound)",
    async (status) => {
      const oid = await seedRecordWithoutIdentity(HELD, { status });
      await expectData(await approveOid(oid), [201]);
      expect(await readUserRecord(HELD)).toMatchObject({ status });
      expect(await readIdentityMeta(oid)).toMatchObject({ oid, email: HELD });
    },
  );

  it("a person who already has an identity record is accepted as before: no identity is written again and the record does not say identityRestored (D-AP2-2: only when the record is missing)", async () => {
    const oid = await seedNoSignInPerson(HELD, { displayName: HELD_NAME });
    const identity = await readIdentityMeta(oid);
    await expectData(await approveOid(oid), [201]);
    expect(await readIdentityMeta(oid)).toEqual(identity);
    const records = await acceptRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.after).not.toHaveProperty("identityRestored");
  });

  it("a password user whose sign-in was set up before the restore still signs in with the same password, and its credential fields are untouched (T-APH-3; T-APH-T2)", async () => {
    const created = ok(
      await createPasswordUser(
        { email: HELD, displayName: HELD_NAME },
        ctxAt(),
      ),
    );
    const done = await completePasswordSetup(
      { token: created.setupToken, password: GOOD_PASSWORD },
      { now: () => NOW },
    );
    expect(done.ok).toBe(true);
    const oid = created.user.oid;
    await removeIdentityRecord(oid);
    const user = await readUserRecord(HELD);
    expect(user).toHaveProperty("passwordHash");
    const reservation = await readUpnReservation(HELD);
    await expectData(await approveOid(oid), [201]);
    const after = await readUserRecord(HELD);
    expect(after).toEqual(user);
    for (const field of CREDENTIAL_FIELDS) {
      expect(after?.[field]).toEqual(user?.[field]);
    }
    expect(await readUpnReservation(HELD)).toEqual(reservation);
    expect(
      await authorizePasswordUser(
        { email: HELD.toUpperCase(), password: GOOD_PASSWORD },
        { now: () => new Date(NOW.getTime() + 60_000) },
      ),
    ).toMatchObject({ oid, tid: "local", email: HELD });
  }, 60_000);
});

describe("Approve a person the app already holds - the server decides (T-APH-4; T-APH-T3, D-AP2-5)", () => {
  const NOT_AMONG_THE_MATCHES = [
    [
      "an oid that names nobody",
      async () => "local:00000000-0000-4000-8000-0000000000ff",
    ],
    [
      "the oid of a held person under another address",
      async () =>
        seedRecordWithoutIdentity(OTHER_ADDRESS, { displayName: OTHER_NAME }),
    ],
    [
      "the oid of a person with an identity under another address",
      async () =>
        seedNoSignInPerson(OTHER_ADDRESS, { displayName: OTHER_NAME }),
    ],
    [
      "the oid of an sso-bound record under the key",
      async () =>
        seedRecordWithoutIdentity(HELD, {
          status: "sso-bound",
          displayName: OTHER_NAME,
        }),
    ],
  ] as const;

  it.each(
    NOT_AMONG_THE_MATCHES.flatMap(([name, seed]) =>
      (["admin", "teamAdminA"] as const).map(
        (caller) => [name, caller, seed] as const,
      ),
    ),
  )(
    "%s, named by %s while a held person does match the key: the same 404 as a missing key, one denied NOT_FOUND record, nothing written - no identity under the named oid (T-APH-4; T-APH-T3)",
    async (name, caller, seed) => {
      await seedInvite(HELD, "team-a");
      if (!name.includes("sso-bound")) {
        await seedRecordWithoutIdentity(HELD, { displayName: HELD_NAME });
      }
      const named = await seed();
      signInAs(caller);
      const stored = await nonAuditItems();
      const refused = await expectError(
        await approveOid(named),
        404,
        "NOT_FOUND",
      );
      expect(await nonAuditItems()).toEqual(stored);
      // No identity was restored for the held person under the key either.
      expect(await localIdentitiesWithEmail(HELD)).toEqual([]);
      expect(await affiliationOf(named)).toBeNull();
      expect(await listPendingFor([HELD])).toHaveLength(1);
      expect(await acceptRecords()).toEqual([]);
      await expectOneDenied({
        actor: CALLERS[caller].oid,
        action: "affiliation.invite.accept",
        code: "NOT_FOUND",
        forbiddenRaw: [OTHER_ADDRESS, OTHER_NAME],
      });
      resetDeniedAudit();
      const missing = await expectError(
        await accept("team-a", "nobody@example.com", { oid: named }),
        404,
        "NOT_FOUND",
      );
      expectSameBody(refused, missing, OTHER_ADDRESS, OTHER_NAME, "local:");
    },
  );

  it("a held person who is already in another team: a lead gets the 404 of a missing key, an admin 409 ALREADY_AFFILIATED; nothing is written, no identity (T-APH-4; D-AP-3, T-INV6 unchanged)", async () => {
    await seedInvite(HELD, "team-a");
    const oid = await seedRecordWithoutIdentity(HELD);
    await seedMember(oid, "team-c");
    const stored = await nonAuditItems();
    signInAs("teamAdminA");
    await expectError(await approveOid(oid), 404, "NOT_FOUND");
    signInAs("admin");
    await expectError(await approveOid(oid), 409, "ALREADY_AFFILIATED");
    expect(await nonAuditItems()).toEqual(stored);
    expect(await readIdentityMeta(oid)).toBeUndefined();
    expect(await acceptRecords()).toEqual([]);
  });

  it("a held person who holds a privileged role is 409 PRIVILEGED_TARGET for an admin and a lead; nothing is written, no identity (D-AP2-5: the privileged-target rule is unchanged)", async () => {
    await seedInvite(HELD, "team-a");
    const oid = await seedRecordWithoutIdentity(HELD);
    ok(
      await grantRole(
        { oid, role: "internal-admin", reason: "cover" },
        seedCtx(),
      ),
    );
    const stored = await nonAuditItems();
    for (const caller of ["admin", "teamAdminA"] as const) {
      resetDeniedAudit();
      signInAs(caller);
      await expectError(await approveOid(oid), 409, "PRIVILEGED_TARGET");
    }
    expect(await nonAuditItems()).toEqual(stored);
    expect(await readIdentityMeta(oid)).toBeUndefined();
    expect(await acceptRecords()).toEqual([]);
  });

  it("an oid together with withoutSignIn is still 400 and the caller's own key is still 403; the client's body never decides the match (D-AP2-5; T-AP2)", async () => {
    await seedInvite(HELD, "team-a");
    const oid = await seedRecordWithoutIdentity(HELD);
    const stored = await nonAuditItems();
    await expectError(
      await accept("team-a", HELD, { oid, withoutSignIn: true }),
      400,
      "BAD_REQUEST",
    );
    expect(await nonAuditItems()).toEqual(stored);
  });

  it("two approvers of the same held person in flight: one 201, one 409 CONFLICT with the sentence of its reason; one identity record, one membership, one accept record, one denied record (T-APH-4)", async () => {
    await seedInvite(HELD, "team-a");
    const oid = await seedRecordWithoutIdentity(HELD, {
      displayName: HELD_NAME,
    });
    const [a, b] = await Promise.all([approveOid(oid), approveOid(oid)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = await expectError(a.status === 409 ? a : b, 409, "CONFLICT");
    const denied = await deniedToday();
    expect(denied).toHaveLength(1);
    const reason = (denied[0] as { reason?: RefusalReason }).reason;
    expect(["invite-changed", "replay"]).toContain(reason);
    expect(loser.error.message).toBe(SENTENCES[reason as RefusalReason]);
    expect(await localIdentitiesWithEmail(HELD)).toHaveLength(1);
    expect(await affiliationOf(oid)).toMatchObject({ version: 1 });
    expect(await acceptRecords()).toHaveLength(1);
    expect(await listPendingFor([HELD])).toEqual([]);
  });

  it("a second approver who runs between the first approver's reads and write loses with the sentence of its reason, and nothing more is written (T-APH-4)", async () => {
    await seedInvite(HELD, "team-a");
    const oid = await seedRecordWithoutIdentity(HELD);
    let winner: Response | null = null;
    seam.beforeWrite = async () => {
      winner = await approveOid(oid);
    };
    const loser = await expectError(await approveOid(oid), 409, "CONFLICT");
    expect((winner as Response | null)?.status).toBe(201);
    const denied = await deniedToday();
    expect(denied).toHaveLength(1);
    const reason = (denied[0] as { reason?: RefusalReason }).reason;
    expect(["invite-changed", "replay"]).toContain(reason);
    expect(loser.error.message).toBe(SENTENCES[reason as RefusalReason]);
    expect(await localIdentitiesWithEmail(HELD)).toHaveLength(1);
    expect(await acceptRecords()).toHaveLength(1);
  });
});

// T-APH-5 and T-APH-6 as one complete table: every row of D-AP2-3, for an
// administrator and a lead, each row's code, exact sentence, nothing written,
// the `reason` of the denied record, and nobody else named.
const WKEY = "newhire@example.com";
describe("Approve a person the app already holds - the refusal table (T-APH-5, T-APH-6; D-AP2-3, D-AP2-4, T-APH-T1)", () => {
  const CALLERS_UNDER_TEST = ["admin", "teamAdminA"] as const;
  type Row = {
    name: string;
    reason: RefusalReason;
    seed: () => Promise<unknown>;
    forbidden: string[];
    modes: ("before the read" | "between the read and the write")[];
  };
  const BOTH = ["before the read", "between the read and the write"] as const;
  const linkTo = (usage: string[], aliases: string[]) => async () => {
    ok(
      await putIdentityLink(
        {
          oid: PEOPLE.bob.oid,
          usageIdentities: usage,
          aliases,
          version: null,
        },
        seedCtx(),
      ),
    );
  };
  const BOB_NAMES = [PEOPLE.bob.email, PEOPLE.bob.name, PEOPLE.bob.oid];
  const ROWS: Row[] = [
    {
      name: "somebody now matches: a person with an identity record",
      reason: "now-matches",
      seed: () => seedNoSignInPerson(WKEY, { displayName: "Existing Person" }),
      forbidden: ["Existing Person"],
      modes: [...BOTH],
    },
    {
      name: "somebody now matches: a held person (a user record, no identity record)",
      reason: "now-matches",
      seed: () =>
        seedRecordWithoutIdentity(WKEY, { displayName: "Existing Person" }),
      forbidden: ["Existing Person"],
      modes: [...BOTH],
    },
    {
      name: "the address is the reserved sign-in name of another user record",
      reason: "upn-reserved",
      seed: () =>
        seedNoSignInPerson(OTHER_ADDRESS, {
          displayName: OTHER_NAME,
          expectedUpn: WKEY,
        }),
      forbidden: [OTHER_ADDRESS, OTHER_NAME],
      modes: [...BOTH],
    },
    {
      name: "the address is another person's usage identity",
      reason: "usage-key-claimed",
      seed: linkTo([WKEY], []),
      forbidden: BOB_NAMES,
      modes: [...BOTH],
    },
    {
      name: "the address is another person's alias",
      reason: "usage-key-claimed",
      seed: linkTo([], [WKEY]),
      forbidden: BOB_NAMES,
      modes: [...BOTH],
    },
    {
      name: "the user record is sso-bound (its local identity still there)",
      reason: "sso-bound-other-address",
      seed: () =>
        seedNoSignInPerson(WKEY, {
          status: "sso-bound",
          displayName: "Bound Person",
        }),
      forbidden: ["Bound Person"],
      modes: ["before the read"],
    },
    {
      name: "the user record is sso-bound (its local identity gone, as after a bind)",
      reason: "sso-bound-other-address",
      seed: () =>
        seedRecordWithoutIdentity(WKEY, {
          status: "sso-bound",
          displayName: "Bound Person",
        }),
      forbidden: ["Bound Person"],
      modes: ["before the read"],
    },
  ];

  beforeEach(async () => {
    await seedInvite(WKEY, "team-a");
  });

  it.each(
    ROWS.flatMap((row) =>
      row.modes.flatMap((mode) =>
        CALLERS_UNDER_TEST.map((caller) => [row, mode, caller] as const),
      ),
    ).map(([row, mode, caller]) => [row.name, mode, caller, row] as const),
  )(
    "withoutSignIn, %s, set up %s, by %s: 409 CONFLICT, the sentence of its reason, nothing written, one denied record with the reason, nobody else named (T-APH-5, T-APH-6)",
    async (_name, mode, caller, row) => {
      signInAs(caller);
      const send = () => accept("team-a", WKEY, { withoutSignIn: true });
      if (mode === "before the read") {
        await row.seed();
        const stored = await nonAuditItems();
        await expectRefusal({
          res: await send(),
          reason: row.reason,
          actor: CALLERS[caller].oid,
          key: WKEY,
          forbidden: row.forbidden,
          stored,
        });
      } else {
        const { res, stored } = await acceptWithChange(async () => {
          await row.seed();
        }, send);
        await expectRefusal({
          res,
          reason: row.reason,
          actor: CALLERS[caller].oid,
          key: WKEY,
          forbidden: row.forbidden,
          stored,
        });
      }
      expect(await listPendingFor([WKEY])).toHaveLength(1);
    },
  );

  const CHANGES = [
    "its version was raised",
    "it was removed",
    "it was moved to another team",
  ] as const;
  // Applies the named change to the invite of `key` (the seam's work).
  async function changeInvite(key: string, change: (typeof CHANGES)[number]) {
    if (change === "its version was raised") {
      await bumpInviteVersion(key);
      return;
    }
    await removeInviteItem(key);
    if (change === "it was moved to another team") {
      await seedInvite(key, "team-b");
    }
  }

  // Each body kind meets the invite-changed refusal: withoutSignIn (the invite
  // of WKEY, seeded above), the oid of a held person (restored on approve) and
  // the oid of a signed-in candidate (Jane, the invite of KEY, seeded at the
  // top of the file).
  const INVITE_BODIES = [
    ["withoutSignIn", "sends withoutSignIn"],
    ["a held person", "names the oid of a held person"],
    ["a signed-in candidate", "names the oid of a signed-in candidate"],
  ] as const;

  it.each(
    INVITE_BODIES.flatMap(([body]) =>
      CHANGES.flatMap((change) =>
        CALLERS_UNDER_TEST.map((caller) => [body, change, caller] as const),
      ),
    ),
  )(
    "%s: when the invite changed since the dialog opened (%s), %s gets 409 CONFLICT 'This invite changed', nothing written, one denied record with reason invite-changed (T-APH-5; D-AP2-3)",
    async (body, change, caller) => {
      let key = WKEY;
      let payload: Record<string, unknown> = { withoutSignIn: true };
      if (body === "a held person") {
        key = "held.invite@example.com";
        await seedInvite(key, "team-a");
        payload = { oid: await seedRecordWithoutIdentity(key), reason: REASON };
      } else if (body === "a signed-in candidate") {
        key = KEY;
        payload = { oid: JANE_OID, reason: REASON };
      }
      signInAs(caller);
      const { res, stored } = await acceptWithChange(
        () => changeInvite(key, change),
        () => accept("team-a", key, payload),
      );
      await expectRefusal({
        res,
        reason: "invite-changed",
        actor: CALLERS[caller].oid,
        key,
        stored,
      });
    },
  );

  it.each(CALLERS_UNDER_TEST)(
    "%s: a replay (the person is already in this team) is 409 CONFLICT 'already a member of this team', for withoutSignIn and for the oid of a held person; nothing written, one denied record with reason replay (T-APH-5; D-AP2-3)",
    async (caller) => {
      signInAs(caller);
      await expectData(
        await accept("team-a", WKEY, { withoutSignIn: true }),
        [201],
      );
      let stored = await nonAuditItems();
      const firstAccepts = (await acceptRecords()).length;
      expect(firstAccepts).toBe(1);
      await expectRefusal({
        res: await accept("team-a", WKEY, { withoutSignIn: true }),
        reason: "replay",
        actor: CALLERS[caller].oid,
        key: WKEY,
        stored,
        acceptRecordsBefore: firstAccepts,
      });

      resetDeniedAudit();
      const heldKey = "held.replay@example.com";
      const oid = await seedRecordWithoutIdentity(heldKey);
      await seedInvite(heldKey, "team-a");
      await expectData(await approveOid(oid, heldKey), [201]);
      stored = await nonAuditItems();
      const acceptsBefore = (await acceptRecords()).length;
      const deniedBefore = (await deniedToday()).map((d) => JSON.stringify(d));
      expect(deniedBefore).toHaveLength(1); // the first replay's record
      const res = await approveOid(oid, heldKey);
      const { error } = await expectError(res, 409, "CONFLICT");
      expect(error.message).toBe(SENTENCES.replay);
      expect(await nonAuditItems()).toEqual(stored);
      expect(await acceptRecords()).toHaveLength(acceptsBefore);
      // Exactly one new denied record: the earlier one stays stored.
      const denied = (await deniedToday()).filter(
        (d) => !deniedBefore.includes(JSON.stringify(d)),
      );
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ code: "CONFLICT", reason: "replay" });
      expectNamesNobodyElse(
        [JSON.stringify({ error }), JSON.stringify(denied[0])],
        heldKey,
        [WKEY],
      );
    },
  );

  it("no refusal of the table is the catch-all, and a refusal that is not in the table (a missing key) keeps its own code (T-APH-5; D-AP2-3: no catch-all for the approve)", async () => {
    await seedNoSignInPerson(WKEY);
    const { error } = await expectError(
      await accept("team-a", WKEY, { withoutSignIn: true }),
      409,
      "CONFLICT",
    );
    expect(error.message).not.toBe(CATCH_ALL);
    await expectError(
      await accept("team-a", "nobody@example.com", { withoutSignIn: true }),
      404,
      "NOT_FOUND",
    );
  });
});
