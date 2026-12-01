import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GOOD_PASSWORD,
  LEGACY_TOTP_CIPHER,
  readLocalUserItem,
} from "@/test/support/password-test-support";
import {
  NOW,
  dumpTable,
  auditRecords,
  ctxAt,
  ok,
} from "@/test/support/access-test-support";
import { grantAdminScope } from "@/lib/data/access/admin-scopes";
import {
  createPasswordUser,
  deletePasswordUser,
  getPasswordUser,
  issueSetupLink,
  setPasswordSignIn,
} from "@/lib/data/access/password-users";
import { getPasswordCredential } from "@/lib/data/access/password-credentials-store";
import { grantRole } from "@/lib/data/access/role-grants";
import {
  readUserRecord,
  seedNoSignInPerson,
} from "@/test/support/no-sign-in-support";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  testDoc,
} from "@/test/support/test-support";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);

import {
  completePasswordSetup,
  previewPasswordSetup,
} from "@/lib/auth/password-setup";
import { authorizePasswordUser } from "@/lib/auth/password-credentials";

// Source: docs/specs/2026-11-10-access-control.md — "Password users" (Setup
// D22, Passwords), D38 (authenticator codes removed), threat T24.
// Assumed API: completePasswordSetup({ token, password },
//   { now?: () => Date }) -> { ok: true; identity: { oid; tid: "local"; email; authMethod: "password" } }
//   | { ok: false; code: "INVALID_LINK" | "WEAK_PASSWORD" }
// A failed attempt (weak password) does not consume the token.
// Argon2id runs at the master user's parameters, hence the timeouts.
const ctx = ctxAt();
const deps = { now: () => NOW };
const EMAIL = "alice@example.com";

beforeAll(ensureTestTable);
beforeEach(clearTable);

const newUser = async () =>
  ok(await createPasswordUser({ email: EMAIL, displayName: "Alice" }, ctx));

describe("completePasswordSetup", { timeout: 30_000 }, () => {
  it("sets an Argon2id password, returns the identity and audits the setup", async () => {
    const { user, setupToken } = await newUser();
    const result = await completePasswordSetup(
      { token: setupToken, password: GOOD_PASSWORD },
      deps,
    );
    expect(result).toMatchObject({
      ok: true,
      identity: {
        oid: user.oid,
        tid: "local",
        email: EMAIL,
        authMethod: "password",
      },
    });
    const dump = await dumpTable();
    expect(dump).toContain("$argon2id$");
    expect(dump).not.toContain(GOOD_PASSWORD);
    expect(
      (await auditRecords()).some(
        (r) => r.action === "localuser.update" && r.actor === user.oid,
      ),
    ).toBe(true);
    expect(
      await authorizePasswordUser(
        { email: EMAIL, password: GOOD_PASSWORD },
        deps,
      ),
    ).toMatchObject({ oid: user.oid });
  });

  it("returns the credentialVersion the setup produced, matching the store (F7)", async () => {
    const { setupToken } = await newUser();
    const result = await completePasswordSetup(
      { token: setupToken, password: GOOD_PASSWORD },
      deps,
    );
    const stored = (await getPasswordCredential(EMAIL))?.credentialVersion;
    expect(stored).toBe(1);
    expect(result).toMatchObject({
      ok: true,
      identity: { credentialVersion: stored },
    });
  });

  it("is single use: the same token fails the second time", async () => {
    const { setupToken } = await newUser();
    expect(
      (
        await completePasswordSetup(
          { token: setupToken, password: GOOD_PASSWORD },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      await completePasswordSetup(
        { token: setupToken, password: "a different long passphrase" },
        deps,
      ),
    ).toEqual({ ok: false, code: "INVALID_LINK" });
  });

  it("gives one identical generic error for unknown, used and expired tokens", async () => {
    const { setupToken } = await newUser();
    const unknown = await completePasswordSetup(
      { token: "A".repeat(43), password: GOOD_PASSWORD },
      deps,
    );
    const expired = await completePasswordSetup(
      { token: setupToken, password: GOOD_PASSWORD },
      { now: () => new Date(NOW.getTime() + 72 * 3_600_000 + 1_000) },
    );
    const second = await newUser2();
    await completePasswordSetup(
      { token: second, password: GOOD_PASSWORD },
      deps,
    );
    const used = await completePasswordSetup(
      { token: second, password: GOOD_PASSWORD },
      deps,
    );
    expect(unknown).toEqual({ ok: false, code: "INVALID_LINK" });
    expect(expired).toEqual(unknown);
    expect(used).toEqual(unknown);
  });

  it("is refused while the password sign-in switch is off, without consuming the token (D24, T28)", async () => {
    const { setupToken } = await newUser();
    ok(await setPasswordSignIn({ enabled: false, entraConfigured: true }, ctx));
    expect(
      await completePasswordSetup(
        { token: setupToken, password: GOOD_PASSWORD },
        deps,
      ),
    ).toEqual({ ok: false, code: "INVALID_LINK" });
    ok(await setPasswordSignIn({ enabled: true, entraConfigured: true }, ctx));
    expect(
      (
        await completePasswordSetup(
          { token: setupToken, password: GOOD_PASSWORD },
          deps,
        )
      ).ok,
    ).toBe(true);
  });

  it("accepts the token just inside its 72 h window", async () => {
    const { setupToken } = await newUser();
    const result = await completePasswordSetup(
      { token: setupToken, password: GOOD_PASSWORD },
      { now: () => new Date(NOW.getTime() + 72 * 3_600_000 - 1_000) },
    );
    expect(result.ok).toBe(true);
  });

  it("rejects common, too-short and too-long passwords without consuming the token", async () => {
    const { setupToken } = await newUser();
    for (const password of ["password1234", "short-11-ch", "x".repeat(129)]) {
      expect(
        await completePasswordSetup({ token: setupToken, password }, deps),
      ).toEqual({
        ok: false,
        code: "WEAK_PASSWORD",
      });
    }
    expect(
      (
        await completePasswordSetup(
          { token: setupToken, password: GOOD_PASSWORD },
          deps,
        )
      ).ok,
    ).toBe(true);
  });

  it("accepts a password at the 128-character limit", async () => {
    const { setupToken } = await newUser();
    const password = "Zq7-".repeat(32);
    expect(password).toHaveLength(128);
    expect(
      (await completePasswordSetup({ token: setupToken, password }, deps)).ok,
    ).toBe(true);
  });

  it("a reset invalidates the previous token (T24)", async () => {
    const first = await newUser();
    const reset = ok(await issueSetupLink(EMAIL, ctxAt(NOW, "req-2")));
    expect(
      await completePasswordSetup(
        { token: first.setupToken, password: GOOD_PASSWORD },
        deps,
      ),
    ).toEqual({ ok: false, code: "INVALID_LINK" });
    expect(
      (
        await completePasswordSetup(
          { token: reset.setupToken, password: GOOD_PASSWORD },
          deps,
        )
      ).ok,
    ).toBe(true);
  });

  it("a delete invalidates the token (T24)", async () => {
    const { setupToken } = await newUser();
    ok(await deletePasswordUser(EMAIL, ctx));
    expect(
      await completePasswordSetup(
        { token: setupToken, password: GOOD_PASSWORD },
        deps,
      ),
    ).toEqual({
      ok: false,
      code: "INVALID_LINK",
    });
    expect(await getPasswordUser(EMAIL)).toBeNull();
  });
});

// Access Control D38 / T-AU2: setup asks for a password only, whatever the role.
describe(
  "no authenticator code at setup (D38, T-AU2)",
  { timeout: 30_000 },
  () => {
    it("completes with the password alone for an internal-admin grant", async () => {
      const { user, setupToken } = await newUser();
      ok(
        await grantRole(
          { oid: user.oid, role: "internal-admin", reason: "r" },
          ctx,
        ),
      );
      expect(
        await completePasswordSetup(
          { token: setupToken, password: GOOD_PASSWORD },
          deps,
        ),
      ).toMatchObject({ ok: true, identity: { oid: user.oid } });
    });

    it("completes with the password alone for an internal-org-admin grant and for an admin scope", async () => {
      const a = await newUser();
      ok(
        await grantRole(
          { oid: a.user.oid, role: "internal-org-admin", reason: "r" },
          ctx,
        ),
      );
      expect(
        (
          await completePasswordSetup(
            { token: a.setupToken, password: GOOD_PASSWORD },
            deps,
          )
        ).ok,
      ).toBe(true);
      const b = ok(
        await createPasswordUser(
          { email: "bob@example.com", displayName: "Bob" },
          ctx,
        ),
      );
      ok(
        await grantAdminScope(
          { oid: b.user.oid, scopeType: "team", scopeId: "t1" },
          ctx,
        ),
      );
      expect(
        (
          await completePasswordSetup(
            { token: b.setupToken, password: GOOD_PASSWORD },
            deps,
          )
        ).ok,
      ).toBe(true);
    });

    it("never returns TOTP_REQUIRED or TOTP_INVALID, even for a posted totp input, and writes no secret", async () => {
      const { user, setupToken } = await newUser();
      ok(
        await grantRole(
          { oid: user.oid, role: "internal-admin", reason: "r" },
          ctx,
        ),
      );
      const result = await completePasswordSetup(
        {
          token: setupToken,
          password: GOOD_PASSWORD,
          totp: { secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", code: "000000" },
        } as never,
        deps,
      );
      expect(result.ok).toBe(true);
      const item = await readLocalUserItem(EMAIL);
      expect(item).not.toHaveProperty("totpCipher");
      expect(item).not.toHaveProperty("totpLastStep");
      expect(await dumpTable()).not.toContain("GEZDGNBVGY3TQOJQ");
      expect(await dumpTable()).not.toContain(LEGACY_TOTP_CIPHER);
    });
  },
);

async function newUser2(): Promise<string> {
  const { setupToken } = ok(
    await createPasswordUser(
      { email: "bob@example.com", displayName: "Bob" },
      ctx,
    ),
  );
  return setupToken;
}

// Source: docs/specs/2026-11-10-access-control.md - "Approve without a sign-in"
// D-AP-7 (a setup attempt with that email answers as an unknown email does),
// T-AP6, T-AP-T3, T-AP9 (a setup link from Settings -> Password users uses the
// existing reset: the status becomes `enabled`, setup pending).
describe(
  "a person without a sign-in and the setup link (T-AP6, T-AP9; D-AP-7, T-AP-T3)",
  { timeout: 60_000 },
  () => {
    const PERSON = "noone@example.com";

    it("a live link whose record is not enabled is INVALID_LINK and the preview is null: nothing is written (T-AP6, T-AP-T3)", async () => {
      const { setupToken } = await newUser();
      await testDoc().send(
        new UpdateCommand({
          TableName: TEST_TABLE_NAME,
          Key: { PK: `LOCALUSER#${EMAIL}`, SK: "META" },
          UpdateExpression: "SET #s = :s",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":s": "no-sign-in" },
        }),
      );
      const before = await readUserRecord(EMAIL);
      expect(await previewPasswordSetup(setupToken, deps)).toBeNull();
      expect(
        await completePasswordSetup(
          { token: setupToken, password: GOOD_PASSWORD },
          deps,
        ),
      ).toEqual({ ok: false, code: "INVALID_LINK" });
      expect(await readUserRecord(EMAIL)).toEqual(before);
      expect(await readUserRecord(EMAIL)).not.toHaveProperty("passwordHash");
    });

    it("a well-formed token for a person who never had a link is INVALID_LINK, the same answer as an unknown token, and the record is untouched (T-AP6)", async () => {
      await seedNoSignInPerson(PERSON);
      const before = await readUserRecord(PERSON);
      const token = "A".repeat(43);
      expect(await previewPasswordSetup(token, deps)).toBeNull();
      expect(
        await completePasswordSetup({ token, password: GOOD_PASSWORD }, deps),
      ).toEqual({ ok: false, code: "INVALID_LINK" });
      expect(await readUserRecord(PERSON)).toEqual(before);
    });

    it("T-AP9: after Send setup link the record is enabled with a setup pending, no password; the link completes and the person signs in with the password", async () => {
      const oid = await seedNoSignInPerson(PERSON);
      const { setupToken } = ok(await issueSetupLink(PERSON, ctx));
      expect(await readUserRecord(PERSON)).toMatchObject({
        status: "enabled",
        setupTokenHash: expect.any(String),
        setupExpiresAt: expect.any(String),
      });
      expect(await readUserRecord(PERSON)).not.toHaveProperty("passwordHash");
      expect(await previewPasswordSetup(setupToken, deps)).toMatchObject({
        email: PERSON,
      });
      const done = await completePasswordSetup(
        { token: setupToken, password: GOOD_PASSWORD },
        deps,
      );
      expect(done).toMatchObject({
        ok: true,
        identity: { oid, email: PERSON },
      });
      expect(
        await authorizePasswordUser(
          { email: PERSON, password: GOOD_PASSWORD },
          deps,
        ),
      ).toMatchObject({ oid, email: PERSON, authMethod: "password" });
    });
  },
);
