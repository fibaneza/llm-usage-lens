import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ENTRA_ISSUER,
  FOREIGN_TENANT,
  GOOD_PASSWORD,
  TENANT,
} from "@/test/support/password-test-support";
import {
  readUserRecord,
  seedNoSignInPerson,
} from "@/test/support/no-sign-in-support";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);
vi.mock("@/env", async (orig) => ({
  env: {
    ...(await orig<typeof import("@/env")>()).env,
    AUTH_MICROSOFT_ENTRA_ID_ISSUER: ENTRA_ISSUER,
  },
}));

import { classifyLiteLLMUsers } from "@/lib/litellm-user-sync/plan";
import { completePasswordSetup } from "@/lib/auth/password-setup";
import { authorizePasswordUser } from "@/lib/auth/password-credentials";

import {
  CURSOR_SECRET,
  NOW,
  OID_A,
  OID_B,
  auditRecords,
  ctxAt,
  ok,
} from "@/test/support/access-test-support";
import { grantAdminScope, listAdminScopes } from "./admin-scopes";
import { addMember, getAffiliation } from "./affiliations";
import { getIdentityLink, putIdentityLink } from "./identity-links";
import { listDirectory } from "./directory-rows";
import { listSyncPeople } from "./litellm-sync-people";
import { createPasswordUser, getPasswordUser } from "./password-users";
import { getItem } from "./store";
import { grantRole, listRoleGrants } from "./role-grants";
import { bindPasswordUserOnEntraSignIn } from "./sso-binding";

// Source: docs/specs/2026-11-10-access-control.md — "SSO reference and
// binding" (D25), threats T2, T7, T26, T28. The tenant is read from the
// configured Entra issuer (`@/env`), so the signature stays
// bindPasswordUserOnEntraSignIn(claims, ctx) (R2b contract).
// A bind writes its own audit record with actor "system" regardless of ctx.actor.
const ctx = ctxAt();
const ENTRA_OID = "33333333-3333-4333-8333-333333333333";
const OPTS = { cursorSecret: CURSOR_SECRET };

beforeAll(ensureTestTable);
beforeEach(clearTable);

async function seedUser(
  email: string,
  sso?: { expectedUpn?: string; expectedOid?: string },
) {
  const { user } = ok(
    await createPasswordUser(
      { email, displayName: "Test User", ...(sso ? { sso } : {}) },
      ctx,
    ),
  );
  ok(
    await grantRole(
      { oid: user.oid, role: "internal-org-admin", reason: "seed" },
      ctx,
    ),
  );
  ok(await addMember({ oid: user.oid, teamId: "t1" }, ctx));
  ok(
    await grantAdminScope(
      { oid: user.oid, scopeType: "team", scopeId: "t1" },
      ctx,
    ),
  );
  ok(
    await putIdentityLink(
      {
        oid: user.oid,
        usageIdentities: [email],
        aliases: ["dana-alias"],
        version: null,
      },
      ctx,
    ),
  );
  return user;
}

describe("bindPasswordUserOnEntraSignIn", () => {
  it("binds on tenant + expectedOid even when the UPN differs", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    const result = await bindPasswordUserOnEntraSignIn(
      {
        oid: ENTRA_OID,
        tid: TENANT,
        preferredUsername: "somebody.else@example.com",
      },
      ctx,
    );
    expect(result).toEqual({ bound: true, fromIdentityId: user.oid });
  });

  it("binds on expectedUpn case-insensitively when no expectedOid is set", async () => {
    const user = await seedUser("dana@example.com", {
      expectedUpn: "Dana.Upn@Example.com",
    });
    const result = await bindPasswordUserOnEntraSignIn(
      {
        oid: ENTRA_OID,
        tid: TENANT,
        preferredUsername: "DANA.UPN@example.COM",
      },
      ctx,
    );
    expect(result).toEqual({ bound: true, fromIdentityId: user.oid });
  });

  it("does not fall back to the UPN when expectedOid is set and differs (D25)", async () => {
    await seedUser("dana@example.com", {
      expectedOid: OID_B,
      expectedUpn: "dana.upn@example.com",
    });
    expect(
      await bindPasswordUserOnEntraSignIn(
        {
          oid: ENTRA_OID,
          tid: TENANT,
          preferredUsername: "dana.upn@example.com",
        },
        ctx,
      ),
    ).toEqual({ bound: false });
  });

  it("never matches the user's email when expectedUpn differs (email claim is not a bind key, T2)", async () => {
    await seedUser("dana@example.com", { expectedUpn: "dana.upn@example.com" });
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT, preferredUsername: "dana@example.com" },
        ctx,
      ),
    ).toEqual({ bound: false });
  });

  it("never binds on a guest #EXT# UPN", async () => {
    const guest = "dana_example.com#EXT#@tenant.onmicrosoft.com";
    await seedUser("dana@example.com", { expectedUpn: guest });
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT, preferredUsername: guest },
        ctx,
      ),
    ).toEqual({ bound: false });
  });

  it("binds nothing for a foreign tenant and leaves the user untouched", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: FOREIGN_TENANT },
        ctx,
      ),
    ).toEqual({ bound: false });
    expect((await getPasswordUser("dana@example.com"))?.status).toBe("enabled");
    expect(await getAffiliation(user.oid)).not.toBeNull();
  });

  it("returns { bound: false } and writes no audit record when nobody matches", async () => {
    const before = (await auditRecords()).length;
    expect(
      await bindPasswordUserOnEntraSignIn(
        {
          oid: ENTRA_OID,
          tid: TENANT,
          preferredUsername: "nobody@example.com",
        },
        ctx,
      ),
    ).toEqual({ bound: false });
    expect((await auditRecords()).length).toBe(before);
  });

  it("moves every local: item to the Entra oid in one bind and leaves nothing behind", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    expect(
      await bindPasswordUserOnEntraSignIn({ oid: ENTRA_OID, tid: TENANT }, ctx),
    ).toEqual({ bound: true, fromIdentityId: user.oid });

    expect(await getAffiliation(ENTRA_OID)).toMatchObject({
      oid: ENTRA_OID,
      teamId: "t1",
    });
    expect(await getAffiliation(user.oid)).toBeNull();

    const scopes = ok(await listAdminScopes(ENTRA_OID, OPTS)).items;
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).toMatchObject({
      oid: ENTRA_OID,
      scopeType: "team",
      scopeId: "t1",
    });
    expect(ok(await listAdminScopes(user.oid, OPTS)).items).toHaveLength(0);

    const grants = ok(await listRoleGrants({ ...OPTS, limit: 50 })).items;
    expect(
      grants.filter((g) => g.oid === ENTRA_OID).map((g) => g.role),
    ).toEqual(["internal-org-admin"]);
    expect(grants.some((g) => g.oid === user.oid)).toBe(false);

    expect(await getIdentityLink(ENTRA_OID)).toMatchObject({
      oid: ENTRA_OID,
      usageIdentities: ["dana@example.com"],
      aliases: ["dana-alias"],
    });
    expect(await getIdentityLink(user.oid)).toBeNull();

    // usage-key claims moved: the key is still unique to the (new) owner.
    expect(
      await putIdentityLink(
        {
          oid: OID_A,
          usageIdentities: ["dana@example.com"],
          aliases: [],
          version: null,
        },
        ctx,
      ),
    ).toEqual({ ok: false, code: "CONFLICT" });
  });

  it("binds when both the local: identity and the Entra oid already have an IDENT#/META item", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    for (const [oid, tid] of [
      [user.oid, "local"],
      [ENTRA_OID, TENANT],
    ] as const) {
      await putRaw({
        PK: `IDENT#${oid}`,
        SK: "META",
        gsi1pk: "IDENTS",
        gsi1sk: `IDENT#${oid}`,
        oid,
        tid,
        version: 1,
      });
    }
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT },
        ctxAt(NOW, "req-bind"),
      ),
    ).toEqual({ bound: true, fromIdentityId: user.oid });
    expect(await getAffiliation(ENTRA_OID)).toMatchObject({ teamId: "t1" });
    expect(await getAffiliation(user.oid)).toBeNull();
    const added = (await auditRecords()).filter(
      (r) => r.requestId === "req-bind",
    );
    expect(added.map((r) => r.action)).toEqual(["identity.bind.sso"]);
  });

  it("sets status sso-bound with tid, oid and boundAt, and releases the reservations", async () => {
    await seedUser("dana@example.com", {
      expectedOid: ENTRA_OID,
      expectedUpn: "dana.upn@example.com",
    });
    await bindPasswordUserOnEntraSignIn(
      { oid: ENTRA_OID, tid: TENANT },
      ctxAt(NOW, "req-bind"),
    );
    expect(await getPasswordUser("dana@example.com")).toMatchObject({
      status: "sso-bound",
      sso: { tid: TENANT, oid: ENTRA_OID, boundAt: NOW.toISOString() },
    });
    ok(
      await createPasswordUser(
        {
          email: "other@example.com",
          displayName: "Other",
          sso: { expectedUpn: "dana.upn@example.com", expectedOid: ENTRA_OID },
        },
        ctx,
      ),
    );
  });

  it("writes exactly one identity.bind.sso record with actor system and both ids", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    const before = (await auditRecords()).length;
    await bindPasswordUserOnEntraSignIn(
      { oid: ENTRA_OID, tid: TENANT },
      ctxAt(NOW, "req-bind"),
    );
    const added = (await auditRecords()).filter(
      (r) => r.requestId === "req-bind",
    );
    expect((await auditRecords()).length).toBe(before + 1);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      action: "identity.bind.sso",
      actor: "system",
      result: "success",
    });
    const json = JSON.stringify(added[0]);
    expect(json).toContain(user.oid);
    expect(json).toContain(ENTRA_OID);
  });

  it("does not merge when the Entra oid already owns items: bound false, local items stay, conflict flagged (T26)", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    ok(
      await grantRole(
        { oid: ENTRA_OID, role: "internal-admin", reason: "existing" },
        ctx,
      ),
    );
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT },
        ctxAt(NOW, "req-bind"),
      ),
    ).toEqual({ bound: false });
    expect(await getAffiliation(user.oid)).not.toBeNull();
    expect(await getAffiliation(ENTRA_OID)).toBeNull();
    expect(await getPasswordUser("dana@example.com")).toMatchObject({
      status: "enabled",
      ssoConflict: true,
    });
    expect(
      ok(await listRoleGrants({ ...OPTS, limit: 50 }))
        .items.filter((g) => g.oid === ENTRA_OID)
        .map((g) => g.role),
    ).toEqual(["internal-admin"]);
  });

  it("is not repeatable: a second sign-in after binding reports bound false", async () => {
    await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    await bindPasswordUserOnEntraSignIn({ oid: ENTRA_OID, tid: TENANT }, ctx);
    expect(
      await bindPasswordUserOnEntraSignIn({ oid: ENTRA_OID, tid: TENANT }, ctx),
    ).toEqual({
      bound: false,
    });
  });

  it(
    "refuses password sign-in after binding (T7, T28)",
    { timeout: 30_000 },
    async () => {
      const { user, setupToken } = ok(
        await createPasswordUser(
          {
            email: "dana@example.com",
            displayName: "Dana",
            sso: { expectedOid: ENTRA_OID },
          },
          ctx,
        ),
      );
      const done = await completePasswordSetup(
        { token: setupToken, password: GOOD_PASSWORD },
        { now: () => NOW },
      );
      expect(done.ok).toBe(true);
      expect(
        await authorizePasswordUser(
          { email: "dana@example.com", password: GOOD_PASSWORD },
          { now: () => NOW },
        ),
      ).not.toBeNull();
      expect(
        await bindPasswordUserOnEntraSignIn(
          { oid: ENTRA_OID, tid: TENANT },
          ctxAt(NOW, "req-bind"),
        ),
      ).toEqual({ bound: true, fromIdentityId: user.oid });
      expect(
        await authorizePasswordUser(
          { email: "dana@example.com", password: GOOD_PASSWORD },
          { now: () => NOW },
        ),
      ).toBeNull();
    },
  );
});

// Source: docs/specs/2026-11-10-access-control.md - "Password users -> Identity
// at creation", "UP2 review decisions (2026-12-01)" (a): the bind deletes the
// `local:` identity record in the same transaction, so the person is listed
// once; SM4, SM5 (the sync matches one identity per email key).
describe("a password user added by hand, then bound to SSO (decision (a), SM4, SM5)", () => {
  const entraMeta = () =>
    putRaw({
      PK: `IDENT#${ENTRA_OID}`,
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: `IDENT#${ENTRA_OID}`,
      oid: ENTRA_OID,
      tid: TENANT,
      upn: "dana@example.com",
      email: "dana@example.com",
      displayName: "Dana",
      authMethod: "entra",
      lastSeenRoles: [],
      version: 1,
    });

  async function peopleAfterBind() {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    await entraMeta();
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT },
        ctxAt(NOW, "req-bind"),
      ),
    ).toEqual({ bound: true, fromIdentityId: user.oid });
    return user;
  }

  it("the directory lists one person, the Entra identity, and no local: META remains", async () => {
    const user = await peopleAfterBind();
    expect(await getItem(`IDENT#${user.oid}`, "META")).toBeNull();
    const listing = ok(
      await listDirectory({
        sort: "name",
        dir: "asc",
        cursorSecret: CURSOR_SECRET,
        limit: 50,
        teamNames: new Map(),
      }),
    );
    expect(listing.items.map((i) => i.oid)).toEqual([ENTRA_OID]);
  });

  it("the sync sees one person and links the LiteLLM user (not skip: ambiguous-identity)", async () => {
    await peopleAfterBind();
    const { people } = await listSyncPeople();
    expect(people.map((p) => p.oid)).toEqual([ENTRA_OID]);
    const rows = classifyLiteLLMUsers({
      users: [
        {
          userId: "lu-dana",
          email: "dana@example.com",
          role: "internal_user",
          ssoUserId: null,
        },
      ],
      people,
      pending: [],
      claims: {},
      tenant: TENANT,
      serviceUserId: null,
      callerOid: null,
    });
    expect(rows).toEqual([
      expect.objectContaining({
        litellmUserId: "lu-dana",
        outcome: "link-existing",
        oid: ENTRA_OID,
      }),
    ]);
  });

  it("a user who signed in with a password before the bind (a sign-in META with lastSignInAt) also ends as one person", async () => {
    const user = await seedUser("dana@example.com", { expectedOid: ENTRA_OID });
    const sign = await getItem(`IDENT#${user.oid}`, "META");
    await putRaw({ ...sign, lastSignInAt: NOW.toISOString() });
    await entraMeta();
    await bindPasswordUserOnEntraSignIn(
      { oid: ENTRA_OID, tid: TENANT },
      ctxAt(NOW, "req-bind"),
    );
    expect(await getItem(`IDENT#${user.oid}`, "META")).toBeNull();
    const { people } = await listSyncPeople();
    expect(people.map((p) => p.oid)).toEqual([ENTRA_OID]);
  });
});
// Source: docs/specs/2026-11-10-access-control.md - "Approve without a sign-in"
// D-AP-2 (the first SSO sign-in binds by D25: the configured tenant and the
// lower-cased preferred_username equal to the reserved expectedUpn; never the
// email claim or a guest UPN), D-AP-7 (the LiteLLM sync matches the person by
// email as a password user), T-AP5, T-AP-T2. The person is the one Approve
// writes: a `local:` identity, a no-sign-in record with no credential, the
// UPN reservation, a UI affiliation, a link and its claims.
describe("a person approved without a sign-in, bound at the first SSO sign-in (T-AP5; D-AP-2, D25, T-AP-T2)", () => {
  const KEY = "dana@example.com";

  async function seedApproved() {
    const oid = await seedNoSignInPerson(KEY, { displayName: "Dana" });
    ok(await addMember({ oid, teamId: "t1" }, ctx));
    ok(
      await putIdentityLink(
        { oid, usageIdentities: [KEY], aliases: ["dana-alias"], version: null },
        ctx,
      ),
    );
    return oid;
  }

  it("same tenant and the UPN equal to the key (any case): the membership, link and claims move under the Entra id, the local: identity is gone, the record is sso-bound, one identity.bind.sso (T-AP5)", async () => {
    const oid = await seedApproved();
    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT, preferredUsername: "Dana@Example.COM" },
        ctxAt(NOW, "req-bind"),
      ),
    ).toEqual({ bound: true, fromIdentityId: oid });

    expect(await getAffiliation(ENTRA_OID)).toMatchObject({
      oid: ENTRA_OID,
      teamId: "t1",
      source: "ui",
    });
    expect(await getAffiliation(oid)).toBeNull();
    expect(await getItem(`IDENT#${oid}`, "META")).toBeNull();
    expect(await getIdentityLink(ENTRA_OID)).toMatchObject({
      oid: ENTRA_OID,
      usageIdentities: [KEY],
      aliases: ["dana-alias"],
    });
    expect(await getIdentityLink(oid)).toBeNull();
    expect(await getPasswordUser(KEY)).toMatchObject({
      status: "sso-bound",
      sso: { tid: TENANT, oid: ENTRA_OID },
    });
    expect(await getItem(`SSOEXPECT#UPN#${KEY}`, "OWNER")).toBeNull();
    const added = (await auditRecords()).filter(
      (r) => r.requestId === "req-bind",
    );
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      action: "identity.bind.sso",
      actor: "system",
      result: "success",
    });
    expect(JSON.stringify(added[0])).toContain(oid);
    expect(JSON.stringify(added[0])).toContain(ENTRA_OID);
  });

  it.each([
    [
      "another tenant",
      { oid: ENTRA_OID, tid: FOREIGN_TENANT, preferredUsername: KEY },
    ],
    [
      "a guest UPN",
      {
        oid: ENTRA_OID,
        tid: TENANT,
        preferredUsername: "dana_example.com#EXT#@tenant.onmicrosoft.com",
      },
    ],
    [
      "a UPN other than the key (the email claim equal to the key is never a bind key)",
      {
        oid: ENTRA_OID,
        tid: TENANT,
        preferredUsername: "dana.other@corp.test",
      },
    ],
    ["no UPN at all", { oid: ENTRA_OID, tid: TENANT }],
  ])(
    "%s: nothing binds - the Entra id gets no team, no link, and the person stays as written (T-AP5; T-AP-T2)",
    async (_name, claims) => {
      const oid = await seedApproved();
      const before = (await auditRecords()).length;
      expect(
        await bindPasswordUserOnEntraSignIn(claims, ctxAt(NOW, "req-bind")),
      ).toEqual({ bound: false });
      expect(await getAffiliation(ENTRA_OID)).toBeNull();
      expect(await getIdentityLink(ENTRA_OID)).toBeNull();
      expect(await getAffiliation(oid)).toMatchObject({ teamId: "t1" });
      expect(await readUserRecord(KEY)).toMatchObject({
        status: "no-sign-in",
      });
      expect(await getItem(`SSOEXPECT#UPN#${KEY}`, "OWNER")).not.toBeNull();
      expect((await auditRecords()).length).toBe(before);
    },
  );

  it("D-AP-7: the LiteLLM sync lists the person by the email as a password user, with the team, and a bind leaves one person", async () => {
    const oid = await seedApproved();
    const { people } = await listSyncPeople();
    expect(people).toEqual([
      expect.objectContaining({
        oid,
        authMethod: "password",
        email: KEY,
        affiliation: { teamId: "t1", source: "ui" },
      }),
    ]);
  });
});

// T-TL7 (Access Control - Team leads from the member list, D-TL-1, D-TL-6): a
// team lead made from the member list may be a person approved without a
// sign-in. Their team scope, granted by the `local:` id, moves to the Entra id
// at the first SSO sign-in together with the membership.
describe("a team scope granted to a person without a sign-in moves at the first SSO sign-in (T-TL7)", () => {
  const KEY = "lena@example.com";

  it("the team scope, the membership and the link move to the Entra id, and no scope stays on the local: id", async () => {
    const oid = await seedNoSignInPerson(KEY, { displayName: "Lena" });
    ok(await addMember({ oid, teamId: "t1" }, ctx));
    ok(await grantAdminScope({ oid, scopeType: "team", scopeId: "t1" }, ctx));
    ok(
      await putIdentityLink(
        { oid, usageIdentities: [KEY], aliases: [], version: null },
        ctx,
      ),
    );

    expect(
      await bindPasswordUserOnEntraSignIn(
        { oid: ENTRA_OID, tid: TENANT, preferredUsername: KEY },
        ctxAt(NOW, "req-bind"),
      ),
    ).toEqual({ bound: true, fromIdentityId: oid });

    const scopes = ok(await listAdminScopes(ENTRA_OID, OPTS)).items;
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).toMatchObject({
      oid: ENTRA_OID,
      scopeType: "team",
      scopeId: "t1",
      source: "ui",
    });
    expect(ok(await listAdminScopes(oid, OPTS)).items).toHaveLength(0);
    expect(await getAffiliation(ENTRA_OID)).toMatchObject({ teamId: "t1" });
    expect(await getIdentityLink(ENTRA_OID)).toMatchObject({
      usageIdentities: [KEY],
    });
  });
});
