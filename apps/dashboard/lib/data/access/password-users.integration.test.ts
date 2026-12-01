import { createHash } from "node:crypto";

import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readIdentityMeta,
  readUpnReservation,
  readUserRecord,
  seedNoSignInPerson,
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

import {
  NOW,
  dumpTable,
  auditRecords,
  ctxAt,
  ok,
} from "@/test/support/access-test-support";
import { addMember, getAffiliation } from "./affiliations";
import {
  getIdentityLink,
  getLiteLLMUserOwner,
  putIdentityLink,
  writeLiteLLMUserLink,
} from "./identity-links";
import { getPendingLiteLLMLink } from "./pending-litellm-links";
import { litellmUserPk, usageKeyPk } from "./keys";
import { getItem } from "./store";
import {
  changePasswordWrite,
  completePasswordSetupWrite,
  getPasswordCredential,
} from "./password-credentials-store";
import {
  createPasswordUser,
  deletePasswordUser,
  disablePasswordUser,
  enablePasswordUser,
  getPasswordSignIn,
  getPasswordUser,
  getPasswordUserListItem,
  issueSetupLink,
  listPasswordUsers,
  setPasswordSignIn,
  sha256Hex,
  userKey,
} from "./password-users";
import type { AccessResult } from "./result";

// Source: docs/specs/2026-11-10-access-control.md — "Password users"
// (Accounts, Identity, Setup D22, Alongside Entra D24), "SSO reference and
// binding" (reservations), "Data model additions", threats T24, T26.
// Assumed API (R2b-2 contract, tdd-test-engineer):
//   createPasswordUser({ email, displayName, sso?: { expectedUpn?, expectedOid? } }, ctx)
//     -> AccessResult<{ user: PasswordUser; setupToken: string }>
//   PasswordUser = { email, oid: "local:<uuid>", tid: "local", displayName,
//     status: "enabled" | "disabled" | "sso-bound", version,
//     sso: { expectedUpn, expectedOid?, tid?, oid?, boundAt? },
//     setup?: { expiresAt }, ssoConflict?: boolean }   (never a hash or secret)
//   getPasswordUser(email) -> PasswordUser | null
//   disablePasswordUser(email, ctx) / enablePasswordUser(email, ctx) / deletePasswordUser(email, ctx)
//     -> AccessResult<void>; NOT_FOUND when absent
//   issueSetupLink(email, ctx) -> AccessResult<{ setupToken: string }>
//   getPasswordSignIn() -> { enabled: boolean; version: number }   (default on)
//   setPasswordSignIn({ enabled, entraConfigured }, ctx) -> AccessResult<{ enabled; version }>
// Audit actions reuse localuser.create / localuser.update / localuser.delete.
const ctx = ctxAt();
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

beforeAll(ensureTestTable);
beforeEach(clearTable);

const create = (
  email: string,
  sso?: { expectedUpn?: string; expectedOid?: string },
) =>
  createPasswordUser(
    { email, displayName: "Test User", ...(sso ? { sso } : {}) },
    ctx,
  );

describe("createPasswordUser", () => {
  it("lower-cases the email, assigns a local:<uuid> identity and returns a 32-byte setup token once", async () => {
    const { user, setupToken } = ok(await create("Alice@Example.COM"));
    expect(user).toMatchObject({
      email: "alice@example.com",
      tid: "local",
      status: "enabled",
      displayName: "Test User",
      sso: { expectedUpn: "alice@example.com" },
    });
    expect(user.oid).toMatch(/^local:[0-9a-f-]{36}$/);
    expect(setupToken).toMatch(TOKEN);
    expect(await getPasswordUser("ALICE@example.com")).toEqual(user);
  });

  it("writes exactly one localuser.create audit record that carries no token", async () => {
    const { user, setupToken } = ok(await create("alice@example.com"));
    const records = await auditRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "localuser.create",
      category: "change",
      result: "success",
      target: { type: "identity", id: user.oid },
    });
    expect(JSON.stringify(records)).not.toContain(setupToken);
  });

  it("stores only the SHA-256 of the token with a 72 h expiry (T24)", async () => {
    const { user, setupToken } = ok(await create("alice@example.com"));
    const dump = await dumpTable();
    const hash = createHash("sha256").update(setupToken).digest();
    expect(dump).not.toContain(setupToken);
    expect(
      dump.includes(hash.toString("hex")) ||
        dump.includes(hash.toString("base64url")) ||
        dump.includes(hash.toString("base64")),
    ).toBe(true);
    expect(user.setup?.expiresAt).toBe("2026-11-17T10:00:00.000Z");
    expect(NOW.toISOString()).toBe("2026-11-14T10:00:00.000Z");
  });

  it("returns CONFLICT for an email that is already a password user", async () => {
    ok(await create("alice@example.com"));
    const second = await create("ALICE@example.com");
    expect(second).toEqual({ ok: false, code: "CONFLICT" });
    expect(await auditRecords()).toHaveLength(1);
  });

  it("returns CONFLICT when the email is another identity's usage identity or alias", async () => {
    ok(
      await putIdentityLink(
        {
          oid: "00000000-0000-4000-8000-000000000001",
          usageIdentities: ["taken@example.com"],
          aliases: ["alias@example.com"],
          version: null,
        },
        ctx,
      ),
    );
    expect(await create("taken@example.com")).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await create("alias@example.com")).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await getPasswordUser("taken@example.com")).toBeNull();
  });

  it("never exposes a hash, secret or token through the read model", async () => {
    ok(await create("alice@example.com"));
    const json = JSON.stringify(await getPasswordUser("alice@example.com"));
    expect(json).not.toMatch(/argon2|passwordHash|tokenHash|totpSecret/i);
  });
});

describe("SSO reservations (D25, T26)", () => {
  it("reserves expectedOid and expectedUpn so a duplicate is a CONFLICT and creates nothing", async () => {
    ok(
      await create("a@example.com", {
        expectedUpn: "Shared@Example.com",
        expectedOid: "oid-aaa",
      }),
    );
    expect(
      await create("b@example.com", { expectedUpn: "shared@example.com" }),
    ).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await create("c@example.com", { expectedOid: "oid-aaa" })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(await getPasswordUser("b@example.com")).toBeNull();
    expect(await getPasswordUser("c@example.com")).toBeNull();
  });

  it("treats another user's default expectedUpn (their email) as reserved", async () => {
    ok(await create("a@example.com"));
    expect(
      await create("b@example.com", { expectedUpn: "a@example.com" }),
    ).toEqual({
      ok: false,
      code: "CONFLICT",
    });
  });
});

describe("disable, enable, delete", () => {
  it("disables and re-enables with one localuser.update record each", async () => {
    ok(await create("alice@example.com"));
    ok(await disablePasswordUser("alice@example.com", ctx));
    expect((await getPasswordUser("alice@example.com"))?.status).toBe(
      "disabled",
    );
    ok(await enablePasswordUser("alice@example.com", ctx));
    expect((await getPasswordUser("alice@example.com"))?.status).toBe(
      "enabled",
    );
    const updates = (await auditRecords()).filter(
      (r) => r.action === "localuser.update",
    );
    expect(updates).toHaveLength(2);
  });

  it("returns NOT_FOUND for an unknown email", async () => {
    expect(await disablePasswordUser("nobody@example.com", ctx)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(await enablePasswordUser("nobody@example.com", ctx)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(await deletePasswordUser("nobody@example.com", ctx)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
  });

  it("deletes the user, releases its reservations and audits localuser.delete", async () => {
    ok(
      await create("a@example.com", {
        expectedUpn: "upn@example.com",
        expectedOid: "oid-aaa",
      }),
    );
    ok(await deletePasswordUser("a@example.com", ctx));
    expect(await getPasswordUser("a@example.com")).toBeNull();
    expect(
      (await auditRecords()).some((r) => r.action === "localuser.delete"),
    ).toBe(true);
    ok(
      await create("b@example.com", {
        expectedUpn: "upn@example.com",
        expectedOid: "oid-aaa",
      }),
    );
  });
});

describe("issueSetupLink (reset)", () => {
  it("returns a fresh 32-byte token, stores only its hash and a new 72 h expiry", async () => {
    const first = ok(await create("alice@example.com"));
    const later = ctxAt(new Date("2026-11-15T10:00:00.000Z"), "req-2");
    const { setupToken } = ok(await issueSetupLink("alice@example.com", later));
    expect(setupToken).toMatch(TOKEN);
    expect(setupToken).not.toBe(first.setupToken);
    expect((await getPasswordUser("alice@example.com"))?.setup?.expiresAt).toBe(
      "2026-11-18T10:00:00.000Z",
    );
    const dump = await dumpTable();
    expect(dump).not.toContain(setupToken);
    expect(dump).not.toContain(first.setupToken);
    expect(
      (await auditRecords("2026-11-15")).some(
        (r) => r.action === "localuser.update",
      ),
    ).toBe(true);
  });

  it("returns NOT_FOUND for an unknown email", async () => {
    expect(await issueSetupLink("nobody@example.com", ctx)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
  });
});

describe("password sign-in switch (D24, T28)", () => {
  it("is on by default", async () => {
    expect(await getPasswordSignIn()).toMatchObject({ enabled: true });
  });

  it("cannot be turned off while Entra is not configured", async () => {
    expect(
      await setPasswordSignIn({ enabled: false, entraConfigured: false }, ctx),
    ).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect((await getPasswordSignIn()).enabled).toBe(true);
    expect(await auditRecords()).toHaveLength(0);
  });

  it("turns off and on again when Entra is configured, one audit record per change, versioned", async () => {
    const off = ok(
      await setPasswordSignIn({ enabled: false, entraConfigured: true }, ctx),
    );
    expect(off.enabled).toBe(false);
    const on = ok(
      await setPasswordSignIn({ enabled: true, entraConfigured: true }, ctx),
    );
    expect(on.version).toBeGreaterThan(off.version);
    const records = await auditRecords();
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      category: "change",
      result: "success",
      target: { id: "PASSWORD_SIGNIN" },
    });
  });
});

// D29 (Access Control spec - "Password users",
// Credential version): `credentialVersion` on the LOCALUSER item reads 0 while
// absent, and each of these raises it by exactly 1 so older sessions stop
// matching: completing setup, an own password change, an admin reset link and
// a disable (the TOTP reset is removed, D38); a
// delete removes the user. A re-enable does not raise it. Read uncached through
// getPasswordCredential (Rule 60.10). Each write is still one audit record.
describe("credentialVersion (F7)", () => {
  const EMAIL = "alice@example.com";
  const HASH = "$argon2id$v=19$SENTINEL-HASH";
  const version = async () =>
    (await getPasswordCredential(EMAIL))?.credentialVersion;

  async function activeUser() {
    const { setupToken } = ok(await create(EMAIL));
    ok(
      await completePasswordSetupWrite(
        {
          email: EMAIL,
          tokenHash: sha256Hex(setupToken),
          passwordHash: HASH,
        },
        ctxAt(NOW, "req-setup"),
      ),
    );
  }
  const dropAttribute = (names: string) =>
    testDoc().send(
      new UpdateCommand({
        TableName: TEST_TABLE_NAME,
        Key: userKey(EMAIL),
        UpdateExpression: `REMOVE ${names}`,
      }),
    );
  const updates = async () =>
    (await auditRecords()).filter((r) => r.action === "localuser.update");

  it("reads 0 for a user who has not completed setup (the attribute is absent)", async () => {
    ok(await create(EMAIL));
    expect(await version()).toBe(0);
  });

  it("completing setup raises it by 1", async () => {
    await activeUser();
    expect(await version()).toBe(1);
  });

  it("an item stored without the attribute reads 0, and the first change makes it 1", async () => {
    await activeUser();
    await dropAttribute("credentialVersion");
    expect(await version()).toBe(0);
    ok(await changePasswordWrite({ email: EMAIL, passwordHash: HASH }, ctx));
    expect(await version()).toBe(1);
  });

  const CHANGES: [string, () => Promise<unknown>][] = [
    [
      "an own password change",
      () => changePasswordWrite({ email: EMAIL, passwordHash: HASH }, ctx),
    ],
    ["an admin reset link", () => issueSetupLink(EMAIL, ctx)],
    ["a disable", () => disablePasswordUser(EMAIL, ctx)],
  ];

  it.each(CHANGES)(
    "%s raises it by exactly 1 and writes one audit record",
    async (_n, change) => {
      await activeUser();
      const before = await version();
      const auditBefore = (await updates()).length;
      ok((await change()) as AccessResult<unknown>);
      expect(await version()).toBe((before ?? 0) + 1);
      expect((await updates()).length - auditBefore).toBe(1);
    },
  );

  it("raises it again on each further change", async () => {
    await activeUser();
    ok(await changePasswordWrite({ email: EMAIL, passwordHash: HASH }, ctx));
    ok(await issueSetupLink(EMAIL, ctx));
    ok(await disablePasswordUser(EMAIL, ctx));
    expect(await version()).toBe(4);
  });

  it("re-enabling does not raise it", async () => {
    await activeUser();
    ok(await disablePasswordUser(EMAIL, ctx));
    const afterDisable = await version();
    ok(await enablePasswordUser(EMAIL, ctx));
    expect(await version()).toBe(afterDisable);
  });

  it("a delete removes the credential, so an old session has nothing to match", async () => {
    await activeUser();
    ok(await deletePasswordUser(EMAIL, ctx));
    expect(await getPasswordCredential(EMAIL)).toBeNull();
  });

  it("a refused own change (user disabled meanwhile) leaves the version alone", async () => {
    await activeUser();
    ok(await disablePasswordUser(EMAIL, ctx));
    const before = await version();
    const refused = await changePasswordWrite(
      { email: EMAIL, passwordHash: HASH },
      ctx,
    );
    expect(refused.ok).toBe(false);
    expect(await version()).toBe(before);
  });

  describe("self-change marker (re-keys the changing session only)", () => {
    const marker = async () =>
      (await getPasswordCredential(EMAIL))?.selfChangeSignedInAt;

    it("an own change stores the session's signedInAt", async () => {
      await activeUser();
      ok(
        await changePasswordWrite(
          { email: EMAIL, passwordHash: HASH, signedInAt: 1_793_000_000 },
          ctx,
        ),
      );
      expect(await marker()).toBe(1_793_000_000);
    });

    it("an own change without a signedInAt stores no marker", async () => {
      await activeUser();
      ok(await changePasswordWrite({ email: EMAIL, passwordHash: HASH }, ctx));
      expect(await marker()).toBeUndefined();
    });

    it.each([
      ["an admin reset link", () => issueSetupLink(EMAIL, ctx)],
      ["a disable", () => disablePasswordUser(EMAIL, ctx)],
    ])("%s clears it", async (_n, change) => {
      await activeUser();
      ok(
        await changePasswordWrite(
          { email: EMAIL, passwordHash: HASH, signedInAt: 1_793_000_000 },
          ctx,
        ),
      );
      ok((await change()) as AccessResult<unknown>);
      expect(await marker()).toBeUndefined();
    });

    it("a later own change by another session replaces it", async () => {
      await activeUser();
      ok(
        await changePasswordWrite(
          { email: EMAIL, passwordHash: HASH, signedInAt: 1_793_000_000 },
          ctx,
        ),
      );
      ok(
        await changePasswordWrite(
          { email: EMAIL, passwordHash: HASH, signedInAt: 1_793_000_500 },
          ctx,
        ),
      );
      expect(await marker()).toBe(1_793_000_500);
    });
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Password users" - Identity
// at creation (unit UP2); tests T-UP10, T-UP11, T-R4-2 (elevation: an identity
// written before sign-in grants nothing).
// Assumed API: createPasswordUser writes, in its one transaction, the
// IDENT#{oid}/META record shaped as the first password sign-in writes it
// (lib/data/identity.ts upsertIdentity: oid, tid "local", email, displayName,
// authMethod "password", lastSeenRoles [], version 1, createdAt now,
// gsi1pk IDENTS, gsi1sk IDENT#{oid}) with NO lastSignInAt, then runs
// applyPasswordSignInLink (sign-in-sync.ts) for the new identity.
describe("createPasswordUser - identity at creation (T-UP10, T-UP11)", () => {
  const partition = async (pk: string) =>
    (
      await testDoc().send(
        new QueryCommand({
          TableName: TEST_TABLE_NAME,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": pk },
        }),
      )
    ).Items ?? [];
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

  it("writes the identity record for the local: id, shaped as the first password sign-in writes it, with no last sign-in (T-UP10)", async () => {
    const { user } = ok(await create("Ada@Example.com"));
    expect(user.oid).toMatch(/^local:/);
    const meta = await getItem(`IDENT#${user.oid}`, "META");
    expect(meta).toMatchObject({
      PK: `IDENT#${user.oid}`,
      SK: "META",
      oid: user.oid,
      tid: "local",
      email: "ada@example.com",
      displayName: "Test User",
      authMethod: "password",
      lastSeenRoles: [],
      version: 1,
      createdAt: NOW.toISOString(),
      gsi1pk: "IDENTS",
      gsi1sk: `IDENT#${user.oid}`,
    });
    expect(meta).not.toHaveProperty("lastSignInAt");
  });

  it("grants nothing: the identity partition holds only META, no role, scope or affiliation (T-UP10, T-R4-2)", async () => {
    const { user } = ok(await create("ada@example.com"));
    const sks = (await partition(`IDENT#${user.oid}`)).map((i) => i.SK);
    expect(sks).toEqual(["META"]);
    expect(await getAffiliation(user.oid)).toBeNull();
    expect(await dumpTable()).not.toMatch(/ROLEGRANT#|ADMINSCOPE#/);
  });

  it("writes the identity and the user in one transaction: a refused creation leaves no identity record (T-UP10)", async () => {
    ok(await create("ada@example.com"));
    const before = await dumpTable();
    expect(await create("ada@example.com")).toMatchObject({ ok: false });
    expect(await dumpTable()).toBe(before);
  });

  it("a later first password sign-in keeps createdAt and sets the sign-in time (T-UP10; as before this unit)", async () => {
    const { user } = ok(await create("ada@example.com"));
    const { upsertIdentity } = await import("@/lib/data/identity");
    const later = new Date(NOW.getTime() + 3_600_000);
    await upsertIdentity(
      {
        oid: user.oid,
        tid: "local",
        email: "ada@example.com",
        displayName: "Test User",
        roles: [],
        authMethod: "password",
      } as never,
      later,
    );
    expect(await getItem(`IDENT#${user.oid}`, "META")).toMatchObject({
      createdAt: NOW.toISOString(),
      lastSignInAt: later.toISOString(),
      version: 2,
    });
  });

  it("the link step runs the first-sign-in function for PENDING#{email}: mode sync, actor system, claim moved, placeholder gone, no LiteLLM call (T-UP11)", async () => {
    await placeholder("ada@example.com", "lu-ada");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { user } = ok(await create("Ada@Example.com"));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(await getIdentityLink(user.oid)).toMatchObject({
      litellmUserId: "lu-ada",
    });
    expect(await getLiteLLMUserOwner("lu-ada")).toBe(user.oid);
    expect(await getPendingLiteLLMLink("ada@example.com")).toBeNull();
    const set = (await auditRecords()).filter(
      (r) => r.action === "identity.litellm-link.set",
    );
    expect(set).toHaveLength(1);
    expect(set[0]).toMatchObject({ actor: "system", after: { mode: "sync" } });
  });

  it("runs the same function a first password sign-in runs: a spy on applyPasswordSignInLink sees the new oid and email (T-UP11, no copy)", async () => {
    const sync = await import("./sign-in-sync");
    const spy = vi.spyOn(sync, "applyPasswordSignInLink");
    const { user } = ok(await create("ada@example.com"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0].identity).toMatchObject({
      oid: user.oid,
      email: "ada@example.com",
    });
    spy.mockRestore();
  });

  it("a refusal (the LiteLLM user is claimed by another identity) leaves the placeholder, makes no link, and is not a creation error (T-UP11)", async () => {
    ok(
      await writeLiteLLMUserLink(
        {
          oid: "oid-someone-else",
          version: null,
          write: { kind: "set", litellmUserId: "lu-taken", mode: "sync" },
        },
        ctxAt(NOW, "req-other"),
      ),
    );
    await placeholder("ada@example.com", "lu-taken");
    const { user } = ok(await create("ada@example.com"));
    expect(await getIdentityLink(user.oid)).toBeNull();
    expect(await getLiteLLMUserOwner("lu-taken")).toBe("oid-someone-else");
    expect(await getPendingLiteLLMLink("ada@example.com")).not.toBeNull();
    expect(await getItem(`IDENT#${user.oid}`, "META")).not.toBeNull();
    expect(await getPasswordUser("ada@example.com")).not.toBeNull();
  });

  it("with no placeholder creation makes no link and no link record (T-UP11)", async () => {
    const { user } = ok(await create("ada@example.com"));
    expect(await getIdentityLink(user.oid)).toBeNull();
    expect(
      (await auditRecords()).filter((r) =>
        r.action.startsWith("identity.litellm"),
      ),
    ).toEqual([]);
  });

  it("binds no invite: a pending member invite under the same email stays pending (SM8, T-UP11)", async () => {
    const { createPendingItem, listPendingFor } = await import("./pending");
    ok(
      await createPendingItem(
        {
          kind: "affiliation",
          emailOrUpn: "ada@example.com",
          teamId: "team-a",
        },
        ctxAt(NOW, "req-invite"),
      ),
    );
    const { user } = ok(await create("ada@example.com"));
    expect(await getAffiliation(user.oid)).toBeNull();
    expect(await listPendingFor(["ada@example.com"])).toHaveLength(1);
  });

  it("a member added by id works for the new person (the team step, T-UP11)", async () => {
    const { user } = ok(await create("ada@example.com"));
    ok(
      await addMember({ oid: user.oid, teamId: "team-a" }, ctxAt(NOW, "req-m")),
    );
    expect(await getAffiliation(user.oid)).toMatchObject({ teamId: "team-a" });
  });

  it("the delete removes the identity, the membership and the link, and releases the claim (T-UP10)", async () => {
    await placeholder("ada@example.com", "lu-ada");
    const { user } = ok(await create("ada@example.com"));
    ok(
      await addMember({ oid: user.oid, teamId: "team-a" }, ctxAt(NOW, "req-m")),
    );
    expect(await getIdentityLink(user.oid)).not.toBeNull();

    ok(await deletePasswordUser("ada@example.com", ctxAt(NOW, "req-del")));

    expect(await getItem(`IDENT#${user.oid}`, "META")).toBeNull();
    expect(await getAffiliation(user.oid)).toBeNull();
    expect(await getIdentityLink(user.oid)).toBeNull();
    expect(await getLiteLLMUserOwner("lu-ada")).toBeNull();
    expect(await partition(`IDENT#${user.oid}`)).toEqual([]);
  });

  it("the delete of a person who never linked or joined removes the identity and leaves nothing under the oid (T-UP10)", async () => {
    const { user } = ok(await create("ada@example.com"));
    ok(await deletePasswordUser("ada@example.com", ctxAt(NOW, "req-del")));
    expect(await partition(`IDENT#${user.oid}`)).toEqual([]);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Password users -> Identity
// at creation", "UP2 review decisions (2026-12-01)" (b): the delete removes the
// LiteLLM claim and the usage-key claims of the link, each only while it is
// still owned by this person, in the one transaction of at most 100 items; a
// claim another identity has taken is never removed, and above 100 items the
// delete returns a clear error.
describe("deletePasswordUser - the claims of its link (decision (b))", () => {
  const OTHER = "11111111-1111-4111-8111-111111111111";
  const link = (
    oid: string,
    usageIdentities: string[],
    litellmUserId?: string,
  ) =>
    putRaw({
      PK: `IDENT#${oid}`,
      SK: "LINK",
      oid,
      usageIdentities,
      aliases: [],
      ...(litellmUserId ? { litellmUserId } : {}),
      version: 1,
      updatedAt: "2026-11-14T09:00:00.000Z",
    });
  const claim = (pk: string, key: string, oid: string) =>
    putRaw({ PK: pk, SK: "OWNER", key, oid });

  it("keeps a LiteLLM claim or a usage-key claim that another identity now owns, and the delete succeeds", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "ada@example.com", displayName: "Ada" },
        ctx,
      ),
    );
    await link(user.oid, ["ada-alias"], "lu-ada");
    await claim(litellmUserPk("lu-ada"), "lu-ada", OTHER);
    await claim(usageKeyPk("ada-alias"), "ada-alias", OTHER);

    ok(await deletePasswordUser("ada@example.com", ctxAt(NOW, "req-del")));

    expect(await getPasswordUser("ada@example.com")).toBeNull();
    expect(await getLiteLLMUserOwner("lu-ada")).toBe(OTHER);
    expect(await getItem(usageKeyPk("ada-alias"), "OWNER")).toMatchObject({
      oid: OTHER,
    });
  });

  it("still releases the claims it owns, beside one taken by another", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "ada@example.com", displayName: "Ada" },
        ctx,
      ),
    );
    await link(user.oid, ["mine", "theirs"], "lu-ada");
    await claim(litellmUserPk("lu-ada"), "lu-ada", user.oid);
    await claim(usageKeyPk("mine"), "mine", user.oid);
    await claim(usageKeyPk("theirs"), "theirs", OTHER);

    ok(await deletePasswordUser("ada@example.com", ctxAt(NOW, "req-del")));

    expect(await getLiteLLMUserOwner("lu-ada")).toBeNull();
    expect(await getItem(usageKeyPk("mine"), "OWNER")).toBeNull();
    expect(await getItem(usageKeyPk("theirs"), "OWNER")).toMatchObject({
      oid: OTHER,
    });
  });

  it("a delete that needs more than 100 items returns a clear error and deletes nothing", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "ada@example.com", displayName: "Ada" },
        ctx,
      ),
    );
    const keys = Array.from({ length: 100 }, (_, i) => `alias-${i}`);
    await link(user.oid, keys, "lu-ada");
    await claim(litellmUserPk("lu-ada"), "lu-ada", user.oid);
    for (const key of keys) await claim(usageKeyPk(key), key, user.oid);

    const result = await deletePasswordUser(
      "ada@example.com",
      ctxAt(NOW, "req-del"),
    ).then(
      (r) => r,
      () => "threw" as const,
    );

    expect(result).not.toBe("threw");
    expect(result).toMatchObject({ ok: false });
    expect(await getPasswordUser("ada@example.com")).not.toBeNull();
    expect(await getLiteLLMUserOwner("lu-ada")).toBe(user.oid);
    expect(await getItem(`IDENT#${user.oid}`, "META")).not.toBeNull();
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Approve without a sign-in"
// D-AP-1 (status `no-sign-in`, no credential), D-AP-7 (Settings -> Access ->
// Password users lists the record as No sign-in with Send setup link and
// Delete; enable and disable are refused `409 CONFLICT`: there is no sign-in to
// switch; Delete releases the expected-UPN reservation), T-AP9.
describe("a person without a sign-in in Password users (T-AP9; D-AP-1, D-AP-7)", () => {
  const PERSON = "noone@example.com";
  const seed = () => seedNoSignInPerson(PERSON, { displayName: "No One" });

  it("the list row reads status no-sign-in, never pending-setup, with no secret field (T-AP9)", async () => {
    await seed();
    expect(await getPasswordUserListItem(PERSON)).toEqual({
      email: PERSON,
      displayName: "No One",
      status: "no-sign-in",
      totpEnrolled: false,
      createdAt: expect.any(String),
      version: 1,
    });
    const page = ok(
      await listPasswordUsers({ cursorSecret: "cursor-secret", limit: 50 }),
    );
    expect(page.items.map((i) => [i.email, i.status])).toEqual([
      [PERSON, "no-sign-in"],
    ]);
  });

  it("the read model carries the status and the expected UPN, and no setup (D-AP-1)", async () => {
    await seed();
    const user = await getPasswordUser(PERSON);
    expect(user).toMatchObject({
      email: PERSON,
      status: "no-sign-in",
      sso: { expectedUpn: PERSON },
    });
    expect(user?.setup).toBeUndefined();
  });

  it.each([
    ["enable", enablePasswordUser],
    ["disable", disablePasswordUser],
  ] as const)(
    "%s is CONFLICT: the record, its version and the audit log are untouched (T-AP9)",
    async (_name, write) => {
      await seed();
      const before = await readUserRecord(PERSON);
      const records = (await auditRecords()).length;
      expect(await write(PERSON, ctx)).toEqual({ ok: false, code: "CONFLICT" });
      expect(await readUserRecord(PERSON)).toEqual(before);
      expect((await auditRecords()).length).toBe(records);
    },
  );

  it("Send setup link (the existing reset) makes the record enabled with a setup pending; the list row reads pending-setup; one localuser.update record (T-AP9)", async () => {
    await seed();
    const { setupToken } = ok(await issueSetupLink(PERSON, ctx));
    expect(setupToken).toMatch(TOKEN);
    expect(await getPasswordUser(PERSON)).toMatchObject({
      status: "enabled",
      version: 2,
      setup: { expiresAt: expect.any(String) },
    });
    expect((await getPasswordUserListItem(PERSON))?.status).toBe(
      "pending-setup",
    );
    expect(
      (await auditRecords()).filter((r) => r.action === "localuser.update"),
    ).toHaveLength(1);
  });

  it("Delete removes the record, the identity, the membership and the expected-UPN reservation, and audits localuser.delete (D-AP-7)", async () => {
    const oid = await seed();
    ok(await addMember({ oid, teamId: "t1" }, ctx));
    ok(await deletePasswordUser(PERSON, ctx));
    expect(await getPasswordUser(PERSON)).toBeNull();
    expect(await readIdentityMeta(oid)).toBeUndefined();
    expect(await getAffiliation(oid)).toBeNull();
    expect(await readUpnReservation(PERSON)).toBeUndefined();
    expect(
      (await auditRecords()).some((r) => r.action === "localuser.delete"),
    ).toBe(true);
    // The UPN is free again for another record.
    ok(await create("other@example.com", { expectedUpn: PERSON }));
  });
});
