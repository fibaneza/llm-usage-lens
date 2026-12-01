import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  FOREIGN_TENANT,
  GUEST_UPN,
  JANE_OID,
  KEY,
  OTHER_OID,
  seedAdminScopeInvite,
  seedInvite,
  seedSignedIn,
} from "@/test/support/invite-accept-support";
import {
  localIdentitiesWithEmail,
  readIdentityMeta,
  readUpnReservation,
  readUserRecord,
  seedNoSignInPerson,
  seedRecordWithoutIdentity,
} from "@/test/support/no-sign-in-support";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);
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

import {
  ACTOR,
  auditRecords,
  ctxAt,
  faults,
  ok,
  resetFaults,
  seedSsoAffiliation,
} from "@/test/support/access-test-support";
import { addMember, getAffiliation } from "./affiliations";
import { createAppTeam } from "./app-teams";
import { putIdentityLink } from "./identity-links";
import { appTeamPk } from "./keys";
import { createPasswordUser } from "./password-users";
import {
  acceptPendingInvite,
  findMemberTeamOfKey,
  listInviteCandidates,
  listPendingFor,
} from "./pending";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Write: one TransactWriteItems - pending delete on `version`,
// affiliation by `oid` conditional on none, `affiliation.invite.accept` audit
// with actor, pending key, team, target oid, reason, result; Target: the
// server-computed candidate list; Refusals), T-INV1, T-INV4, T-INV6, "Audit
// log" (Covered). Assumed API (contract for the developer):
//   acceptPendingInvite({ emailOrUpn, teamId, version, oid, reason }, ctx)
//     -> AccessResult<MemberAffiliation>
//   listInviteCandidates(emailOrUpn) -> Promise<InviteCandidate[]>
// (searchInviteDirectory is gone: unit TM2, "Approve, a confirmation" - the
// target is always a server-computed candidate; T-TM2)
//   `reason` is optional (unit TM2, 0-280, recorded only when sent)
// The configured tenant is read from the Entra issuer in `@/env`
// (sso-binding precedent).
const REASON = "Confirmed by phone with the invitee";
const accept = (
  over: Partial<Parameters<typeof acceptPendingInvite>[0]> = {},
  requestId = "req-acc",
) =>
  acceptPendingInvite(
    {
      emailOrUpn: KEY,
      teamId: "t1",
      version: 1,
      oid: JANE_OID,
      reason: REASON,
      ...over,
    },
    ctxAt(undefined, requestId),
  );

beforeAll(ensureTestTable);
afterEach(() => {
  tenant.issuer = TENANT_ISSUER;
});
beforeEach(async () => {
  await clearTable();
  resetFaults();
});

describe("acceptPendingInvite", () => {
  it("deletes the pending item, writes the ui affiliation keyed by oid and one affiliation.invite.accept record carrying key, team, oid and reason", async () => {
    await seedInvite(KEY, "t1");
    await seedSignedIn(JANE_OID, { upn: "jane.doe@company.com" });
    const value = ok(await accept());
    expect(value).toMatchObject({
      oid: JANE_OID,
      teamId: "t1",
      source: "ui",
      version: 1,
      createdBy: ACTOR,
    });
    expect(await getAffiliation(JANE_OID)).toEqual(value);
    expect(await listPendingFor([KEY])).toEqual([]);
    const records = (await auditRecords()).filter(
      (r) => r.requestId === "req-acc",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "affiliation.invite.accept",
      category: "change",
      result: "success",
      actor: ACTOR,
      teamId: "t1",
      target: { type: "identity", id: JANE_OID },
    });
    const text = JSON.stringify(records[0]);
    expect(text).toContain(KEY);
    expect(text).toContain(REASON);
  });

  it("leaves a pending admin scope for the same key untouched (member invitations only)", async () => {
    await seedInvite(KEY, "t1");
    await seedAdminScopeInvite(KEY, "team", "t1");
    ok(await accept());
    const left = await listPendingFor([KEY]);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ kind: "adminScope" });
  });

  it("T-INV4: a stale version is CONFLICT and writes nothing", async () => {
    await seedInvite(KEY, "t1");
    const before = (await auditRecords()).length;
    expect(await accept({ version: 2 })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await getAffiliation(JANE_OID)).toBeNull();
    expect(await listPendingFor([KEY])).toHaveLength(1);
    expect((await auditRecords()).length).toBe(before);
  });

  it("T-INV4: a second accept of the same invite is CONFLICT; one affiliation, one accept record", async () => {
    await seedInvite(KEY, "t1");
    ok(await accept());
    expect(await accept({}, "req-acc-2")).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await accept({ oid: OTHER_OID }, "req-acc-3")).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await getAffiliation(OTHER_OID)).toBeNull();
    const accepts = (await auditRecords()).filter(
      (r) => r.action === "affiliation.invite.accept",
    );
    expect(accepts).toHaveLength(1);
  });

  it("T-TM2: without a reason the accept binds and the audit record carries no reason (Accept a pending invite: reason optional, stored only when sent)", async () => {
    await seedInvite(KEY, "t1");
    await seedSignedIn(JANE_OID, { upn: "jane.doe@company.com" });
    ok(await accept({ reason: undefined }, "req-noreason"));
    expect(await getAffiliation(JANE_OID)).toMatchObject({ teamId: "t1" });
    const records = (await auditRecords()).filter(
      (r) => r.requestId === "req-noreason",
    );
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toContain('"reason"');
  });

  it("T-INV4: two accepts in flight at once bind once - one ok, one CONFLICT; one affiliation, one accept record", async () => {
    await seedInvite(KEY, "t1");
    const results = await Promise.all([
      accept({}, "req-acc-a"),
      accept({}, "req-acc-b"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, code: "CONFLICT" },
    ]);
    expect(await getAffiliation(JANE_OID)).toMatchObject({ version: 1 });
    expect(await listPendingFor([KEY])).toEqual([]);
    const accepts = (await auditRecords()).filter(
      (r) => r.action === "affiliation.invite.accept",
    );
    expect(accepts).toHaveLength(1);
  });

  it("an invite pending for another team is CONFLICT and writes nothing", async () => {
    await seedInvite(KEY, "t2");
    expect(await accept({ teamId: "t1" })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await getAffiliation(JANE_OID)).toBeNull();
    expect(await listPendingFor([KEY])).toHaveLength(1);
  });

  it("T-INV6: a target already in a team is ALREADY_AFFILIATED; the invite stays and nothing is written", async () => {
    await seedInvite(KEY, "t1");
    ok(await addMember({ oid: JANE_OID, teamId: "t9" }, ctxAt()));
    const before = (await auditRecords()).length;
    expect(await accept()).toEqual({ ok: false, code: "ALREADY_AFFILIATED" });
    expect(await getAffiliation(JANE_OID)).toMatchObject({ teamId: "t9" });
    expect(await listPendingFor([KEY])).toHaveLength(1);
    expect((await auditRecords()).length).toBe(before);
  });

  it("T-INV6: a target with an SSO-sourced affiliation is MANAGED_BY_SSO; nothing is written", async () => {
    await seedInvite(KEY, "t1");
    await seedSsoAffiliation(JANE_OID, "t9");
    const before = (await auditRecords()).length;
    expect(await accept()).toEqual({ ok: false, code: "MANAGED_BY_SSO" });
    expect(await getAffiliation(JANE_OID)).toMatchObject({
      teamId: "t9",
      source: "sso",
    });
    expect(await listPendingFor([KEY])).toHaveLength(1);
    expect((await auditRecords()).length).toBe(before);
  });

  it("a downstream failure writes one failed record, rethrows, and leaves the invite", async () => {
    await seedInvite(KEY, "t1");
    faults.transact = true;
    await expect(accept()).rejects.toThrow();
    faults.transact = false;
    expect(await listPendingFor([KEY])).toHaveLength(1);
    expect(await getAffiliation(JANE_OID)).toBeNull();
    const failed = (await auditRecords()).filter((r) => r.result === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ action: "affiliation.invite.accept" });
  });
});

describe("listInviteCandidates", () => {
  const ROW_KEYS = ["displayName", "email", "oid", "upn"];

  it("returns the unaffiliated, same-tenant identities matching the key by UPN, guest UPN or stored email, with oid, displayName, upn and email only", async () => {
    await seedSignedIn(JANE_OID, { upn: "JANE@example.com" });
    await seedSignedIn("00000000-0000-4000-8000-0000000003b1", {
      upn: GUEST_UPN,
    });
    await seedSignedIn("00000000-0000-4000-8000-0000000003b2", {
      upn: "jd@company.com",
      email: "Jane@Example.com",
    });
    const rows = await listInviteCandidates(KEY);
    expect(rows.map((r) => r.oid).sort()).toEqual(
      [
        JANE_OID,
        "00000000-0000-4000-8000-0000000003b1",
        "00000000-0000-4000-8000-0000000003b2",
      ].sort(),
    );
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
    }
    const text = JSON.stringify(rows);
    for (const internal of ["failedAttempts", "lockedUntil", "tid", "roles"]) {
      expect(text).not.toContain(internal);
    }
  });

  it("T-INV1: returns nothing else - not an affiliated identity, another tenant, a non-matching or look-alike guest UPN, or an unrelated person", async () => {
    await seedSignedIn(JANE_OID, { upn: KEY });
    const affiliated = "00000000-0000-4000-8000-0000000003c1";
    await seedSignedIn(affiliated, { upn: KEY });
    ok(await addMember({ oid: affiliated, teamId: "t9" }, ctxAt()));
    await seedSignedIn("00000000-0000-4000-8000-0000000003c2", {
      upn: KEY,
      tid: FOREIGN_TENANT,
    });
    await seedSignedIn("00000000-0000-4000-8000-0000000003c3", {
      upn: "jane_example.com.evil#EXT#@contoso.onmicrosoft.com",
    });
    await seedSignedIn("00000000-0000-4000-8000-0000000003c4", {
      upn: "bob@company.com",
      email: "bob@company.com",
    });
    expect((await listInviteCandidates(KEY)).map((r) => r.oid)).toEqual([
      JANE_OID,
    ]);
  });

  // D-TM2d: listInviteCandidates and the accept route share one predicate
  // (named by the key, in the tenant, a person); a non-person is out. It does
  // not drop privileged identities (T-INV3 is the accept route's 409).
  it("D-TM2d: excludes a non-person (authMethod master) and another-tenant identity that name the key, and keeps a privileged person", async () => {
    await seedSignedIn(JANE_OID, { upn: KEY });
    const master = "00000000-0000-4000-8000-0000000003d1";
    await seedSignedIn(master, { upn: KEY });
    await putRaw({
      PK: `IDENT#${master}`,
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: `IDENT#${master}`,
      oid: master,
      tid: "11111111-1111-4111-8111-111111111111",
      upn: KEY,
      displayName: "Master",
      lastSignInAt: "2026-01-01T00:00:00.000Z",
      lastSeenRoles: ["internal-viewer"],
      authMethod: "master",
      version: 1,
    });
    await seedSignedIn("00000000-0000-4000-8000-0000000003d2", {
      upn: KEY,
      tid: FOREIGN_TENANT,
    });
    const privileged = "00000000-0000-4000-8000-0000000003d3";
    await seedSignedIn(privileged, { upn: KEY, roles: ["internal-admin"] });
    expect((await listInviteCandidates(KEY)).map((r) => r.oid).sort()).toEqual(
      [JANE_OID, privileged].sort(),
    );
  });

  it("an identity holding only an admin scope still has no member team and is a candidate", async () => {
    await seedSignedIn(JANE_OID, { upn: KEY });
    await putScope(JANE_OID);
    expect((await listInviteCandidates(KEY)).map((r) => r.oid)).toEqual([
      JANE_OID,
    ]);
  });

  it("fails closed with no Entra tenant configured: no rows, even for a matching identity (Accept a pending invite, Details: no-tenant decision)", async () => {
    await seedSignedIn(JANE_OID, { upn: KEY });
    tenant.issuer = undefined;
    expect(await listInviteCandidates(KEY)).toEqual([]);
    tenant.issuer = TENANT_ISSUER;
    expect(await listInviteCandidates(KEY)).toHaveLength(1);
  });

  it("returns at most 10 rows", async () => {
    for (let i = 0; i < 12; i += 1) {
      await seedSignedIn(manyOid(400 + i), {
        upn: `u${i}@company.com`,
        email: KEY,
      });
    }
    expect(await listInviteCandidates(KEY)).toHaveLength(10);
  });

  it("is never cached: a person who signs in or joins a team shows on the very next read (Rule 60.10)", async () => {
    expect(await listInviteCandidates(KEY)).toEqual([]);
    await seedSignedIn(JANE_OID, { upn: KEY });
    expect((await listInviteCandidates(KEY)).map((r) => r.oid)).toEqual([
      JANE_OID,
    ]);
    ok(await addMember({ oid: JANE_OID, teamId: "t9" }, ctxAt()));
    expect(await listInviteCandidates(KEY)).toEqual([]);
  });
});

const manyOid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function putScope(oid: string): Promise<void> {
  const { grantAdminScope } = await import("./admin-scopes");
  ok(await grantAdminScope({ oid, scopeType: "team", scopeId: "t1" }, ctxAt()));
}
// ---------------------------------------------------------------------------
// Approve without a sign-in (unit AP1). Source: docs/specs/2026-11-10-access-
// control.md - "Approve without a sign-in" D-AP-3 (local: candidates, the shared
// bindable predicate), D-AP-6 (one transaction: the pending delete on its
// version and team, the user record, the UPN reservation and the identity each
// `attribute_not_exists`, the usage-key check, the affiliation, the live-team
// guard, one audit record), T-AP4, T-AP7 (candidates). The role tables and the
// refusal order are the route suite's; here: the data function alone.
// Assumed API (contract for the developer): `acceptPendingInvite` takes, in
// place of `oid`, `{ withoutSignIn: true, displayName?: string }` and returns
// AccessResult<MemberAffiliation> whose `oid` is the new `local:` id.
// ---------------------------------------------------------------------------
const NEW = "newhire@example.com";
const approveNew = (
  over: { version?: number; teamId?: string; displayName?: string } = {},
  requestId = "req-new",
) =>
  acceptPendingInvite(
    {
      emailOrUpn: NEW,
      teamId: over.teamId ?? "t1",
      version: over.version ?? 1,
      withoutSignIn: true,
      displayName: over.displayName ?? "New Hire",
      reason: REASON,
    },
    ctxAt(undefined, requestId),
  );
const personWritten = async () => ({
  user: await readUserRecord(NEW),
  identities: await localIdentitiesWithEmail(NEW),
  reservation: await readUpnReservation(NEW),
});
const NOTHING = { user: undefined, identities: [], reservation: undefined };

describe("acceptPendingInvite - withoutSignIn (T-AP1, T-AP4; D-AP-6)", () => {
  it("writes the user record, the identity, the reservation, the affiliation and one accept record in one call, and deletes the pending item (T-AP1)", async () => {
    await seedInvite(NEW, "t1");
    const value = ok(await approveNew());
    expect(value).toMatchObject({ teamId: "t1", source: "ui", version: 1 });
    expect(value.oid).toMatch(/^local:/);
    expect(await getAffiliation(value.oid)).toEqual(value);
    expect(await listPendingFor([NEW])).toEqual([]);
    const written = await personWritten();
    expect(written.user).toMatchObject({
      oid: value.oid,
      status: "no-sign-in",
      sso: { expectedUpn: NEW },
    });
    expect(written.identities).toHaveLength(1);
    expect(written.reservation).toMatchObject({ email: NEW });
    const records = (await auditRecords()).filter(
      (r) => r.requestId === "req-new",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "affiliation.invite.accept",
      result: "success",
      teamId: "t1",
      target: { type: "identity", id: value.oid },
      after: { emailOrUpn: NEW, personCreated: true, reason: REASON },
    });
  });

  it("T-AP-T4: a stale version is CONFLICT and writes no person", async () => {
    await seedInvite(NEW, "t1");
    const before = (await auditRecords()).length;
    expect(await approveNew({ version: 2 })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await personWritten()).toEqual(NOTHING);
    expect(await listPendingFor([NEW])).toHaveLength(1);
    expect((await auditRecords()).length).toBe(before);
  });

  it("T-AP-T4: an invite pending for another team is CONFLICT and writes no person", async () => {
    await seedInvite(NEW, "t2");
    expect(await approveNew({ teamId: "t1" })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await personWritten()).toEqual(NOTHING);
  });

  it("T-AP-T4: a second approve of the same invite is CONFLICT; one person, one accept record", async () => {
    await seedInvite(NEW, "t1");
    ok(await approveNew());
    expect(await approveNew({}, "req-new-2")).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await localIdentitiesWithEmail(NEW)).toHaveLength(1);
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "affiliation.invite.accept",
      ),
    ).toHaveLength(1);
  });

  it("T-AP4: a key that is another identity's usage identity is CONFLICT; the pending item stays and nothing is written", async () => {
    await seedInvite(NEW, "t1");
    ok(
      await putIdentityLink(
        { oid: OTHER_OID, usageIdentities: [NEW], aliases: [], version: null },
        ctxAt(undefined, "req-link"),
      ),
    );
    expect(await approveNew()).toEqual({ ok: false, code: "CONFLICT" });
    expect(await personWritten()).toEqual(NOTHING);
    expect(await listPendingFor([NEW])).toHaveLength(1);
  });

  it("T-AP4: a key that is a reserved expected UPN of another user is CONFLICT; nothing is written", async () => {
    await seedInvite(NEW, "t1");
    ok(
      await createPasswordUser(
        {
          email: "other.person@example.com",
          displayName: "Other",
          sso: { expectedUpn: NEW },
        },
        ctxAt(undefined, "req-pw"),
      ),
    );
    expect(await approveNew()).toEqual({ ok: false, code: "CONFLICT" });
    expect(await readUserRecord(NEW)).toBeUndefined();
    expect(await localIdentitiesWithEmail(NEW)).toEqual([]);
    expect(await listPendingFor([NEW])).toHaveLength(1);
  });

  it("T-AP4: a user record that already exists under the key is CONFLICT; the record is left as it was", async () => {
    await seedInvite(NEW, "t1");
    await seedNoSignInPerson(NEW, { displayName: "Already Here" });
    expect(await approveNew()).toEqual({ ok: false, code: "CONFLICT" });
    expect(await readUserRecord(NEW)).toMatchObject({
      displayName: "Already Here",
    });
    expect(await localIdentitiesWithEmail(NEW)).toHaveLength(1);
    expect(await listPendingFor([NEW])).toHaveLength(1);
  });

  it("T-AP4, T-AP-T4: two approves in flight create one person - one ok, one CONFLICT; one accept record", async () => {
    await seedInvite(NEW, "t1");
    const results = await Promise.all([
      approveNew({}, "req-a"),
      approveNew({}, "req-b"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, code: "CONFLICT" },
    ]);
    expect(await localIdentitiesWithEmail(NEW)).toHaveLength(1);
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "affiliation.invite.accept",
      ),
    ).toHaveLength(1);
  });

  it("D-AP-6: a downstream failure writes one failed record, rethrows, and leaves no person and the invite", async () => {
    await seedInvite(NEW, "t1");
    faults.transact = true;
    await expect(approveNew()).rejects.toThrow();
    faults.transact = false;
    expect(await personWritten()).toEqual(NOTHING);
    expect(await listPendingFor([NEW])).toHaveLength(1);
    const failed = (await auditRecords()).filter((r) => r.result === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ action: "affiliation.invite.accept" });
  });

  it("D-AP-6 (live-team guard, Delete a created team - No orphan): a team marked deleting takes no person; the invite stays and nothing is written", async () => {
    const team = ok(
      await createAppTeam(
        { name: "Doomed", departmentId: "dept-eng", departmentName: "Eng" },
        ctxAt(undefined, "req-team"),
      ),
    );
    await seedInvite(NEW, team.teamId);
    await testDoc().send(
      new UpdateCommand({
        TableName: TEST_TABLE_NAME,
        Key: { PK: appTeamPk(team.teamId), SK: "META" },
        UpdateExpression: "SET deleting = :t",
        ExpressionAttributeValues: { ":t": true },
      }),
    );
    expect(await approveNew({ teamId: team.teamId })).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(await personWritten()).toEqual(NOTHING);
    expect(await listPendingFor([NEW])).toHaveLength(1);
  });
});

// D-AP-3, T-AP7: the candidates, with and without a configured tenant. One
// predicate (isBindableIdentity) judges the Entra and the local: kinds.
describe("listInviteCandidates - local: candidates (T-AP7; D-AP-3, D-TM2d)", () => {
  const ROW_KEYS = ["displayName", "email", "oid", "upn"];
  const LK = "local.person@example.com";
  const PASSWORD_USER = async () =>
    ok(
      await createPasswordUser(
        { email: LK, displayName: "Pw" },
        ctxAt(undefined, "req-pw"),
      ),
    ).user.oid;
  const NO_SIGN_IN = async () => seedNoSignInPerson(LK);
  const TENANT_STATES = ["configured", "none"] as const;

  it.each(
    TENANT_STATES.flatMap((state) =>
      (
        [
          ["a password user", state, PASSWORD_USER],
          ["a person without a sign-in", state, NO_SIGN_IN],
        ] as const
      ).map((row) => row),
    ),
  )(
    "%s whose sign-in email is the key is a candidate with the Entra tenant %s: oid, displayName, upn and email only (T-AP7)",
    async (_name, state, seed) => {
      const oid = await seed();
      if (state === "none") tenant.issuer = undefined;
      const rows = await listInviteCandidates(LK);
      expect(rows.map((r) => r.oid)).toEqual([oid]);
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual(ROW_KEYS);
      expect(rows[0]).toMatchObject({ email: LK, upn: null });
    },
  );

  it("with no tenant configured only the local: candidates come back, never an Entra identity (T-AP7; INV1 no-tenant decision unchanged)", async () => {
    await seedSignedIn(JANE_OID, { upn: LK });
    const oid = await NO_SIGN_IN();
    expect((await listInviteCandidates(LK)).map((r) => r.oid).sort()).toEqual(
      [JANE_OID, oid].sort(),
    );
    tenant.issuer = undefined;
    expect((await listInviteCandidates(LK)).map((r) => r.oid)).toEqual([oid]);
  });

  it.each([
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
  ] as const)(
    "a local: identity with %s is not a candidate, with or without a tenant (T-AP7)",
    async (_name, seed) => {
      await seed();
      expect(await listInviteCandidates(LK)).toEqual([]);
      tenant.issuer = undefined;
      expect(await listInviteCandidates(LK)).toEqual([]);
    },
  );

  it("a local: candidate that already has a member team is not listed (a lead gets only unaffiliated; D-AP-3)", async () => {
    const oid = await NO_SIGN_IN();
    expect(await listInviteCandidates(LK)).toHaveLength(1);
    ok(await addMember({ oid, teamId: "t9" }, ctxAt()));
    expect(await listInviteCandidates(LK)).toEqual([]);
  });

  it("a local: candidate is found by the lower-cased key whatever the case of the call (D-AP-3: lower-cased, exactly)", async () => {
    const oid = await NO_SIGN_IN();
    expect(
      (await listInviteCandidates(LK.toUpperCase())).map((r) => r.oid),
    ).toEqual([oid]);
  });

  it("findMemberTeamOfKey sees the team of a local: person whose sign-in email is the key, with and without a tenant (T-AP3: the add-by-email message)", async () => {
    const oid = await NO_SIGN_IN();
    ok(await addMember({ oid, teamId: "t9" }, ctxAt()));
    expect(await findMemberTeamOfKey(LK)).toBe("t9");
    tenant.issuer = undefined;
    expect(await findMemberTeamOfKey(LK)).toBe("t9");
  });
});

// ---------------------------------------------------------------------------
// Unit AP2 - Access Control, "Approve a person the app already holds": D-AP2-1
// (a user record keyed by the invite key, not sso-bound, is a candidate with or
// without its identity record), D-AP2-2 (the accept transaction writes the
// missing identity record under the record's own `local:` id, on the condition
// that it does not exist, with the membership and one accept record carrying
// `identityRestored: true`; no credential, status, setup link or reservation
// changes), T-APH-1 to T-APH-3. The route's refusal sentences are in the
// accept route's file.
// ---------------------------------------------------------------------------
const HK = "held.person@example.com";
const HELD_NAME = "Held Person";
const acceptHeld = (
  oid: string,
  over: { version?: number; teamId?: string } = {},
  requestId = "req-held",
) =>
  acceptPendingInvite(
    {
      emailOrUpn: HK,
      teamId: over.teamId ?? "t1",
      version: over.version ?? 1,
      oid,
      reason: REASON,
    },
    ctxAt(undefined, requestId),
  );
const heldState = async (oid: string) => ({
  user: await readUserRecord(HK),
  reservation: await readUpnReservation(HK),
  identity: await readIdentityMeta(oid),
});

describe("listInviteCandidates - held persons (T-APH-1; D-AP2-1)", () => {
  it("a user record with no identity record is a candidate: its own local: id, the record's display name and email, no UPN, signedIn false", async () => {
    const oid = await seedRecordWithoutIdentity(HK, { displayName: HELD_NAME });
    const rows = await listInviteCandidates(HK);
    expect(rows).toEqual([
      {
        oid,
        displayName: HELD_NAME,
        upn: null,
        email: HK,
        signedIn: false,
      },
    ]);
    tenant.issuer = undefined;
    expect((await listInviteCandidates(HK)).map((r) => r.oid)).toEqual([oid]);
  });

  it.each([
    [
      "an sso-bound user record",
      () => seedRecordWithoutIdentity(HK, { status: "sso-bound" }),
    ],
    [
      "a user record under another address",
      () => seedRecordWithoutIdentity("someone.else@example.com"),
    ],
  ] as const)(
    "%s with no identity record is not a candidate",
    async (_name, seed) => {
      await seed();
      expect(await listInviteCandidates(HK)).toEqual([]);
    },
  );

  it("a held person who already has a member team is not listed", async () => {
    const oid = await seedRecordWithoutIdentity(HK);
    ok(await addMember({ oid, teamId: "t9" }, ctxAt()));
    expect(await listInviteCandidates(HK)).toEqual([]);
  });

  it("a person who has both a user record and an identity record is listed once", async () => {
    const oid = await seedNoSignInPerson(HK, { displayName: HELD_NAME });
    expect((await listInviteCandidates(HK)).map((r) => r.oid)).toEqual([oid]);
  });
});

describe("acceptPendingInvite - restoring the identity record (T-APH-2, T-APH-3; D-AP2-2, T-APH-T2)", () => {
  it("writes the identity record as Identity at creation does, the membership, deletes the invite and writes one accept record with identityRestored; the user record and the reservation are untouched", async () => {
    await seedInvite(HK, "t1");
    const oid = await seedRecordWithoutIdentity(HK, { displayName: HELD_NAME });
    const before = await heldState(oid);
    const value = ok(await acceptHeld(oid));
    expect(value).toMatchObject({
      oid,
      teamId: "t1",
      source: "ui",
      version: 1,
    });
    expect(await getAffiliation(oid)).toEqual(value);
    expect(await listPendingFor([HK])).toEqual([]);
    const after = await heldState(oid);
    expect(after.user).toEqual(before.user);
    expect(after.reservation).toEqual(before.reservation);
    expect(after.identity).toMatchObject({
      gsi1pk: "IDENTS",
      oid,
      tid: "local",
      email: HK,
      displayName: HELD_NAME,
      authMethod: "password",
      lastSeenRoles: [],
      version: 1,
    });
    expect(after.identity).not.toHaveProperty("lastSignInAt");
    expect(await localIdentitiesWithEmail(HK)).toHaveLength(1);
    const records = (await auditRecords()).filter(
      (r) => r.requestId === "req-held",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "affiliation.invite.accept",
      result: "success",
      teamId: "t1",
      target: { type: "identity", id: oid },
      after: { emailOrUpn: HK, identityRestored: true, reason: REASON },
    });
    expect(records[0]?.after).not.toHaveProperty("personCreated");
  });

  it("a person whose identity record exists is accepted as before: nothing is restored and the record does not say so", async () => {
    await seedInvite(HK, "t1");
    const oid = await seedNoSignInPerson(HK, { displayName: HELD_NAME });
    const identity = await readIdentityMeta(oid);
    ok(await acceptHeld(oid));
    expect(await readIdentityMeta(oid)).toEqual(identity);
    const records = (await auditRecords()).filter(
      (r) => r.requestId === "req-held",
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.after).not.toHaveProperty("identityRestored");
  });

  it.each([
    [
      "a stale version",
      (oid: string) => acceptHeld(oid, { version: 2 }),
      "CONFLICT",
    ],
    [
      "an invite pending for another team",
      (oid: string) => acceptHeld(oid, { teamId: "t2" }),
      "CONFLICT",
    ],
  ] as const)(
    "%s is refused and the identity record is not written (one transaction: all or nothing)",
    async (_name, run, code) => {
      await seedInvite(HK, "t1");
      const oid = await seedRecordWithoutIdentity(HK);
      const before = await heldState(oid);
      expect(await run(oid)).toEqual({ ok: false, code });
      expect(await heldState(oid)).toEqual(before);
      expect(await getAffiliation(oid)).toBeNull();
      expect(await listPendingFor([HK])).toHaveLength(1);
    },
  );

  it("a person already in a team is ALREADY_AFFILIATED and the identity record is not written", async () => {
    await seedInvite(HK, "t1");
    const oid = await seedRecordWithoutIdentity(HK);
    ok(await addMember({ oid, teamId: "t9" }, ctxAt()));
    expect(await acceptHeld(oid)).toEqual({
      ok: false,
      code: "ALREADY_AFFILIATED",
    });
    expect(await readIdentityMeta(oid)).toBeUndefined();
    expect(await listPendingFor([HK])).toHaveLength(1);
  });

  it("two accepts of the same held person in flight restore once: one ok, one CONFLICT; one identity record, one accept record", async () => {
    await seedInvite(HK, "t1");
    const oid = await seedRecordWithoutIdentity(HK);
    const results = await Promise.all([
      acceptHeld(oid, {}, "req-a"),
      acceptHeld(oid, {}, "req-b"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, code: "CONFLICT" },
    ]);
    expect(await localIdentitiesWithEmail(HK)).toHaveLength(1);
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "affiliation.invite.accept",
      ),
    ).toHaveLength(1);
  });

  it("a downstream failure writes one failed record, rethrows, and leaves no identity record and the invite", async () => {
    await seedInvite(HK, "t1");
    const oid = await seedRecordWithoutIdentity(HK);
    faults.transact = true;
    await expect(acceptHeld(oid)).rejects.toThrow();
    faults.transact = false;
    expect(await readIdentityMeta(oid)).toBeUndefined();
    expect(await getAffiliation(oid)).toBeNull();
    expect(await listPendingFor([HK])).toHaveLength(1);
    const failed = (await auditRecords()).filter((r) => r.result === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ action: "affiliation.invite.accept" });
  });
});
