import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const verifySpy = vi.hoisted(() => vi.fn());
vi.mock("hash-wasm", async (orig) => {
  const actual = await orig<typeof import("hash-wasm")>();
  verifySpy.mockImplementation(actual.argon2Verify);
  return { ...actual, argon2Verify: verifySpy };
});
const eventSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/security-events", () => ({
  recordSecurityEvent: eventSpy,
}));
vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);

import {
  GOOD_PASSWORD,
  OTHER_PASSWORD,
  readLocalUserItem,
  seedLegacyTotp,
} from "@/test/support/password-test-support";
import { NOW, ctxAt, ok } from "@/test/support/access-test-support";
import {
  createPasswordUser,
  deletePasswordUser,
  disablePasswordUser,
  enablePasswordUser,
  setPasswordSignIn,
} from "@/lib/data/access/password-users";
import {
  changePasswordWrite,
  getPasswordCredential,
} from "@/lib/data/access/password-credentials-store";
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

import { authorizePasswordUser } from "@/lib/auth/password-credentials";
import { completePasswordSetup } from "@/lib/auth/password-setup";

// Source: docs/specs/2026-11-10-access-control.md — "Password users"
// (Sign-in, Passwords, Alongside Entra D24), D38, threats T7, T23, T27, T28.
// Assumed API: authorizePasswordUser(credentials: unknown,
//   deps?: { now?: () => Date }) -> { oid; tid: "local"; email; displayName?;
//   authMethod: "password" } | null. Every failure is the same generic null.
// Lockout: 5 failures -> 15 minutes, per user, persisted (not in memory).
const ctx = ctxAt();
const at = (ms = 0) => ({ now: () => new Date(NOW.getTime() + ms) });
const MIN = 60_000;
let seq = 0;

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  verifySpy.mockClear();
  eventSpy.mockReset();
  eventSpy.mockResolvedValue(undefined);
});

async function activeUser(opts: { admin?: boolean } = {}) {
  seq += 1;
  const email = `user${seq}@example.com`;
  const { user, setupToken } = ok(
    await createPasswordUser({ email, displayName: "Test User" }, ctx),
  );
  if (opts.admin) {
    ok(
      await grantRole(
        { oid: user.oid, role: "internal-admin", reason: "seed" },
        ctx,
      ),
    );
  }
  const done = await completePasswordSetup(
    {
      token: setupToken,
      password: GOOD_PASSWORD,
    },
    at(),
  );
  expect(done.ok).toBe(true);
  return { user, email };
}

describe("authorizePasswordUser", { timeout: 60_000 }, () => {
  it("signs in with email (case-insensitive) and password", async () => {
    const { user, email } = await activeUser();
    expect(
      await authorizePasswordUser(
        { email: email.toUpperCase(), password: GOOD_PASSWORD },
        at(MIN),
      ),
    ).toMatchObject({
      oid: user.oid,
      tid: "local",
      email,
      authMethod: "password",
    });
  });

  // Access Control - Match keys per sign-in mode: the identity's email is the stored record's, and a
  // padded submitted email never finds one (no lookup drift; T-SM4).
  it("returns the stored email, and refuses a whitespace-padded submitted email", async () => {
    const { email } = await activeUser();
    const signedIn = await authorizePasswordUser(
      { email: email.toUpperCase(), password: GOOD_PASSWORD },
      at(MIN),
    );
    expect(signedIn?.email).toBe((await getPasswordCredential(email))?.email);
    expect(
      await authorizePasswordUser(
        { email: ` ${email} `, password: GOOD_PASSWORD },
        at(2 * MIN),
      ),
    ).toBeNull();
  });

  // D29: the identity carries the stored
  // credentialVersion so the session can be matched against it per request.
  it("returns the stored credentialVersion, which an own password change raises (F7)", async () => {
    const { email } = await activeUser();
    const first = await authorizePasswordUser(
      { email, password: GOOD_PASSWORD },
      at(MIN),
    );
    expect(first?.credentialVersion).toBe(
      (await getPasswordCredential(email))?.credentialVersion,
    );
    ok(await changePasswordWrite({ email, passwordHash: "x" }, ctx));
    expect((await getPasswordCredential(email))?.credentialVersion).toBe(
      (first?.credentialVersion ?? 0) + 1,
    );
  });

  it("returns null for a wrong password, a malformed payload and an empty password", async () => {
    const { email } = await activeUser();
    expect(
      await authorizePasswordUser({ email, password: OTHER_PASSWORD }, at(MIN)),
    ).toBeNull();
    expect(await authorizePasswordUser({ email }, at(MIN))).toBeNull();
    expect(
      await authorizePasswordUser({ email, password: "" }, at(MIN)),
    ).toBeNull();
    expect(await authorizePasswordUser(null, at(MIN))).toBeNull();
  });

  it("runs the dummy-hash path for an unknown email and returns the same null (T23)", async () => {
    await activeUser();
    verifySpy.mockClear();
    const unknown = await authorizePasswordUser(
      { email: "ghost@example.com", password: GOOD_PASSWORD },
      at(MIN),
    );
    expect(unknown).toBeNull();
    expect(verifySpy).toHaveBeenCalledTimes(1);
  });

  it("verifies exactly once for a known user with a wrong password", async () => {
    const { email } = await activeUser();
    verifySpy.mockClear();
    await authorizePasswordUser({ email, password: OTHER_PASSWORD }, at(MIN));
    expect(verifySpy).toHaveBeenCalledTimes(1);
  });

  it("runs the same Argon2id verify for a locked user and returns the generic null (T23)", async () => {
    const { email } = await activeUser();
    for (let i = 0; i < 5; i += 1) {
      await authorizePasswordUser({ email, password: OTHER_PASSWORD }, at(MIN));
    }
    verifySpy.mockClear();
    expect(
      await authorizePasswordUser(
        { email, password: GOOD_PASSWORD },
        at(2 * MIN),
      ),
    ).toBeNull();
    expect(verifySpy).toHaveBeenCalledTimes(1);
  });

  it("locks the user for 15 minutes after 5 failures, even for the right password", async () => {
    const { email } = await activeUser();
    for (let i = 0; i < 5; i += 1) {
      expect(
        await authorizePasswordUser(
          { email, password: OTHER_PASSWORD },
          at(MIN),
        ),
      ).toBeNull();
    }
    expect(
      await authorizePasswordUser(
        { email, password: GOOD_PASSWORD },
        at(2 * MIN),
      ),
    ).toBeNull();
    expect(
      await authorizePasswordUser(
        { email, password: GOOD_PASSWORD },
        at(MIN + 14 * MIN),
      ),
    ).toBeNull();
    expect(
      await authorizePasswordUser(
        { email, password: GOOD_PASSWORD },
        at(MIN + 15 * MIN + 1_000),
      ),
    ).not.toBeNull();
  });

  it("does not lock another user, and a success resets the failure count", async () => {
    const a = await activeUser();
    const b = await activeUser();
    for (let i = 0; i < 5; i += 1) {
      await authorizePasswordUser(
        { email: a.email, password: OTHER_PASSWORD },
        at(MIN),
      );
    }
    expect(
      await authorizePasswordUser(
        { email: b.email, password: GOOD_PASSWORD },
        at(2 * MIN),
      ),
    ).not.toBeNull();
    for (let round = 0; round < 2; round += 1) {
      for (let i = 0; i < 4; i += 1) {
        await authorizePasswordUser(
          { email: b.email, password: OTHER_PASSWORD },
          at(3 * MIN),
        );
      }
      expect(
        await authorizePasswordUser(
          { email: b.email, password: GOOD_PASSWORD },
          at(3 * MIN),
        ),
      ).not.toBeNull();
    }
  });

  it("refuses a disabled user, then accepts again once re-enabled", async () => {
    const { email } = await activeUser();
    ok(await disablePasswordUser(email, ctx));
    expect(
      await authorizePasswordUser({ email, password: GOOD_PASSWORD }, at(MIN)),
    ).toBeNull();
    ok(await enablePasswordUser(email, ctx));
    expect(
      await authorizePasswordUser({ email, password: GOOD_PASSWORD }, at(MIN)),
    ).not.toBeNull();
  });

  it("refuses a deleted user", async () => {
    const { email } = await activeUser();
    ok(await deletePasswordUser(email, ctx));
    expect(
      await authorizePasswordUser({ email, password: GOOD_PASSWORD }, at(MIN)),
    ).toBeNull();
  });

  it("refuses a user who has not completed setup (no password yet)", async () => {
    ok(
      await createPasswordUser(
        { email: "fresh@example.com", displayName: "Fresh" },
        ctx,
      ),
    );
    expect(
      await authorizePasswordUser(
        { email: "fresh@example.com", password: GOOD_PASSWORD },
        at(MIN),
      ),
    ).toBeNull();
  });
});

describe("password sign-in switch (D24, T28)", { timeout: 60_000 }, () => {
  it("refuses every password user while the switch is off and accepts again when on", async () => {
    const a = await activeUser();
    const b = await activeUser();
    ok(await setPasswordSignIn({ enabled: false, entraConfigured: true }, ctx));
    expect(
      await authorizePasswordUser(
        { email: a.email, password: GOOD_PASSWORD },
        at(MIN),
      ),
    ).toBeNull();
    expect(
      await authorizePasswordUser(
        { email: b.email, password: GOOD_PASSWORD },
        at(MIN),
      ),
    ).toBeNull();
    ok(await setPasswordSignIn({ enabled: true, entraConfigured: true }, ctx));
    expect(
      await authorizePasswordUser(
        { email: a.email, password: GOOD_PASSWORD },
        at(MIN),
      ),
    ).not.toBeNull();
  });
});

// Access Control D38 / T-AU1: the authenticator code is gone for everyone.
describe(
  "no authenticator code at sign-in (D38, T-AU1)",
  { timeout: 60_000 },
  () => {
    it("signs in an internal-admin with the password alone", async () => {
      const { user, email } = await activeUser({ admin: true });
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD },
          at(2 * MIN),
        ),
      ).toMatchObject({ oid: user.oid, authMethod: "password" });
    });

    it("ignores a stored secret and deletes it with its last step at the next successful sign-in", async () => {
      const { user, email } = await activeUser({ admin: true });
      await seedLegacyTotp(email);
      expect(await readLocalUserItem(email)).toHaveProperty("totpCipher");
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD },
          at(2 * MIN),
        ),
      ).toMatchObject({ oid: user.oid });
      const item = await readLocalUserItem(email);
      expect(item).toBeDefined();
      expect(item).not.toHaveProperty("totpCipher");
      expect(item).not.toHaveProperty("totpLastStep");
    });

    it("keeps a stored secret on a refused sign-in (wrong password) and still gives the generic null", async () => {
      const { email } = await activeUser();
      await seedLegacyTotp(email);
      expect(
        await authorizePasswordUser(
          { email, password: OTHER_PASSWORD },
          at(2 * MIN),
        ),
      ).toBeNull();
      expect(await readLocalUserItem(email)).toHaveProperty("totpCipher");
    });

    it("ignores a submitted totp key (the code is not a credential)", async () => {
      const { email } = await activeUser({ admin: true });
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD, totp: "000000" },
          at(2 * MIN),
        ),
      ).not.toBeNull();
    });

    it("still locks an internal-admin after 5 failures (T23)", async () => {
      const { email } = await activeUser({ admin: true });
      for (let i = 0; i < 5; i += 1) {
        await authorizePasswordUser(
          { email, password: OTHER_PASSWORD },
          at(MIN),
        );
      }
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD },
          at(2 * MIN),
        ),
      ).toBeNull();
    });

    it("a user promoted to internal-admin after setup signs in with the password alone", async () => {
      const { user, email } = await activeUser();
      ok(
        await grantRole(
          { oid: user.oid, role: "internal-admin", reason: "promoted" },
          ctx,
        ),
      );
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD },
          at(MIN),
        ),
      ).not.toBeNull();
    });
  },
);

// Source: docs/specs/2026-11-10-access-control.md - "Approve without a sign-in"
// D-AP-7 (a password sign-in with that email answers as an unknown email does:
// the one generic error, no session), T-AP6, T-AP-T3 (no credential is
// written and the status is not `enabled`, so the record cannot sign in).
describe(
  "a person without a sign-in cannot sign in with a password (T-AP6; D-AP-7, T-AP-T3)",
  { timeout: 60_000 },
  () => {
    const EMAIL = "noone@example.com";

    it("is the generic null of an unknown email: one dummy verify, no identity, the record untouched and no lockout state written", async () => {
      await seedNoSignInPerson(EMAIL);
      const before = await readUserRecord(EMAIL);
      verifySpy.mockClear();
      expect(
        await authorizePasswordUser(
          { email: EMAIL, password: GOOD_PASSWORD },
          at(MIN),
        ),
      ).toBeNull();
      expect(verifySpy).toHaveBeenCalledTimes(1);
      const unknown = await authorizePasswordUser(
        { email: "ghost@example.com", password: GOOD_PASSWORD },
        at(2 * MIN),
      );
      expect(unknown).toBeNull();
      expect(verifySpy).toHaveBeenCalledTimes(2);
      expect(await readUserRecord(EMAIL)).toEqual(before);
    });

    it("stays refused after any number of attempts, in any case of the email, and never reads as locked or enabled", async () => {
      await seedNoSignInPerson(EMAIL);
      for (let i = 0; i < 6; i += 1) {
        expect(
          await authorizePasswordUser(
            {
              email: i % 2 ? EMAIL.toUpperCase() : EMAIL,
              password: GOOD_PASSWORD,
            },
            at(MIN + i),
          ),
        ).toBeNull();
      }
      expect(await readLocalUserItem(EMAIL)).toMatchObject({
        status: "no-sign-in",
      });
      expect(await readLocalUserItem(EMAIL)).not.toHaveProperty("lockedUntil");
    });

    it("T-AP-T3: even a record that holds a valid password hash is refused while its status is not enabled", async () => {
      const { email } = await activeUser();
      await testDoc().send(
        new UpdateCommand({
          TableName: TEST_TABLE_NAME,
          Key: { PK: `LOCALUSER#${email}`, SK: "META" },
          UpdateExpression: "SET #s = :s",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":s": "no-sign-in" },
        }),
      );
      verifySpy.mockClear();
      expect(
        await authorizePasswordUser(
          { email, password: GOOD_PASSWORD },
          at(MIN),
        ),
      ).toBeNull();
      expect(verifySpy).toHaveBeenCalledTimes(1);
      expect((await getPasswordCredential(email))?.status).toBe("no-sign-in");
    });
  },
);

// Source: implementation-phases - SV1, SV-D2 / T-SV1-2; Access Control threat
// T23 (a detection signal for password guessing), Rule 50.6 (id-only). A wrong
// password for a usable credential records `auth.password.failure`; an attempt
// the lockout refuses records `auth.password.lockout`; an unknown email has no
// oid and records nothing.
describe("authorizePasswordUser security events (SV-D2, T23)", () => {
  const recorded = () => eventSpy.mock.calls.map(([event]) => event);

  it("a wrong password records exactly one auth.password.failure, failed, carrying the oid only", async () => {
    const { user, email } = await activeUser();
    await authorizePasswordUser({ email, password: OTHER_PASSWORD }, at(MIN));
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({
      action: "auth.password.failure",
      result: "failed",
      oid: user.oid,
    });
    const serialised = JSON.stringify(recorded());
    expect(serialised).not.toContain(email);
    expect(serialised).not.toContain(OTHER_PASSWORD);
    expect(serialised).not.toContain("$argon2");
  });

  it("an attempt refused by the lockout records exactly one auth.password.lockout and no failure", async () => {
    const { user, email } = await activeUser();
    for (let i = 0; i < 5; i += 1) {
      await authorizePasswordUser({ email, password: OTHER_PASSWORD }, at(MIN));
    }
    eventSpy.mockClear();
    expect(
      await authorizePasswordUser(
        { email, password: GOOD_PASSWORD },
        at(2 * MIN),
      ),
    ).toBeNull();
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({
      action: "auth.password.lockout",
      result: "failed",
      oid: user.oid,
    });
    expect(JSON.stringify(recorded())).not.toContain(email);
  });

  it("an unknown email records nothing (no oid; a flood must not fill the audit table)", async () => {
    await activeUser();
    await authorizePasswordUser(
      { email: "ghost@example.com", password: OTHER_PASSWORD },
      at(MIN),
    );
    expect(recorded()).toEqual([]);
  });
});
