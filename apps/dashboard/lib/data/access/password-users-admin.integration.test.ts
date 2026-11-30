import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
  CURSOR_SECRET,
  NOW,
  collectPages,
  ctxAt,
  ok,
} from "@/test/support/access-test-support";
import { seedLegacyTotp } from "@/test/support/password-test-support";
import { listIdentitiesBounded } from "./identities";
import { completePasswordSetupWrite } from "./password-credentials-store";
import {
  createPasswordUser,
  deletePasswordUser,
  disablePasswordUser,
  listPasswordUsers,
  sha256Hex,
  userKey,
} from "./password-users";

// Source: docs/specs/2026-11-10-access-control.md - "Password users"
// (Accounts, Setup D22, Passwords: a hash is never returned; D38: the TOTP
// reset is removed, the list keeps `totpEnrolled` from a stored secret),
// "API routes (additions)" (/api/password-users GET),
// "Enforcement" item 4 (auth data is read uncached), "Audit log" (every write
// one record; a failure writes none), threat T24. Spec: Access Control "API routes (additions)".
// Assumed API (tdd-test-engineer, slice 2; both are server-only, uncached):
//   listPasswordUsers({ cursorSecret, cursor?, limit? })
//     -> AccessResult<Page<PasswordUserListItem>>  (BAD_CURSOR for a bad cursor)
//     PasswordUserListItem = { email, displayName, status, totpEnrolled,
//       createdAt, version }, ordered by email; status is
//       "enabled" | "disabled" | "pending-setup" | "sso-bound" where
//       "pending-setup" = enabled with no password set yet. Never a hash,
//       TOTP secret, token or token hash. Lives in ./password-users.
const PASSWORD_HASH = "$argon2id$v=19$SENTINEL-PASSWORD-HASH";
const FORBIDDEN_WORDS =
  /argon2|SENTINEL|passwordHash|totpCipher|totpSecret|tokenHash|setupTokenHash/i;

beforeAll(ensureTestTable);
beforeEach(clearTable);

let n = 0;
const next = () => ctxAt(NOW, `req-${++n}`);

const create = (email: string, name = "Test User") =>
  createPasswordUser({ email, displayName: name }, next());

async function complete(email: string, token: string, withTotp = true) {
  ok(
    await completePasswordSetupWrite(
      {
        email,
        tokenHash: sha256Hex(token),
        passwordHash: PASSWORD_HASH,
      },
      next(),
    ),
  );
  if (withTotp) await seedLegacyTotp(email);
}

async function setRawStatus(email: string, status: string) {
  await testDoc().send(
    new UpdateCommand({
      TableName: TEST_TABLE_NAME,
      Key: userKey(email),
      UpdateExpression: "SET #s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":s": status },
    }),
  );
}

const list = (options: { cursor?: string; limit?: number } = {}) =>
  listPasswordUsers({ cursorSecret: CURSOR_SECRET, ...options });

describe("listPasswordUsers", () => {
  it("returns an empty page when there are no users", async () => {
    expect(await list()).toEqual({ ok: true, value: { items: [] } });
  });

  it("lists a new user with the contract fields only", async () => {
    ok(await create("alice@example.com", "Alice"));
    expect(ok(await list()).items).toEqual([
      {
        email: "alice@example.com",
        displayName: "Alice",
        status: "pending-setup",
        totpEnrolled: false,
        createdAt: NOW.toISOString(),
        version: 1,
      },
    ]);
  });

  it("derives status: pending-setup, enabled, disabled, sso-bound", async () => {
    ok(await create("pending@example.com"));
    const active = ok(await create("active@example.com"));
    await complete("active@example.com", active.setupToken, false);
    const off = ok(await create("off@example.com"));
    await complete("off@example.com", off.setupToken, false);
    ok(await disablePasswordUser("off@example.com", next()));
    ok(await create("bound@example.com"));
    await setRawStatus("bound@example.com", "sso-bound");
    const by = Object.fromEntries(
      ok(await list()).items.map((r) => [r.email, r.status]),
    );
    expect(by).toEqual({
      "pending@example.com": "pending-setup",
      "active@example.com": "enabled",
      "off@example.com": "disabled",
      "bound@example.com": "sso-bound",
    });
  });

  it("a disabled user who never finished setup is still disabled, not pending", async () => {
    ok(await create("a@example.com"));
    ok(await disablePasswordUser("a@example.com", next()));
    expect(ok(await list()).items[0]?.status).toBe("disabled");
  });

  it("reports totpEnrolled from a legacy stored secret (kept list field, D38), without exposing it", async () => {
    const a = ok(await create("with@example.com"));
    await complete("with@example.com", a.setupToken, true);
    const b = ok(await create("without@example.com"));
    await complete("without@example.com", b.setupToken, false);
    const by = Object.fromEntries(
      ok(await list()).items.map((r) => [r.email, r.totpEnrolled]),
    );
    expect(by).toEqual({
      "with@example.com": true,
      "without@example.com": false,
    });
  });

  it("never exposes a hash, TOTP secret, token or token hash", async () => {
    const a = ok(await create("a@example.com"));
    await complete("a@example.com", a.setupToken);
    const b = ok(await create("b@example.com"));
    const json = JSON.stringify(ok(await list()));
    expect(json).not.toMatch(FORBIDDEN_WORDS);
    for (const token of [a.setupToken, b.setupToken]) {
      expect(json).not.toContain(token);
      expect(json).not.toContain(sha256Hex(token));
    }
  });

  it("lists only users: reservations, setup links and usage keys are not rows", async () => {
    ok(
      await createPasswordUser(
        {
          email: "a@example.com",
          displayName: "A",
          sso: { expectedUpn: "a@corp.example.com", expectedOid: "oid-a" },
        },
        next(),
      ),
    );
    expect(ok(await list()).items.map((r) => r.email)).toEqual([
      "a@example.com",
    ]);
  });

  it("orders by email and follows the opaque cursor to the end", async () => {
    for (const email of ["c@example.com", "a@example.com", "b@example.com"]) {
      ok(await create(email));
    }
    const { items, pages } = await collectPages((cursor) =>
      list({ limit: 2, ...(cursor ? { cursor } : {}) }),
    );
    expect(pages).toBe(2);
    expect(items.map((r) => r.email)).toEqual([
      "a@example.com",
      "b@example.com",
      "c@example.com",
    ]);
  });

  it("returns BAD_CURSOR for a tampered cursor", async () => {
    ok(await create("a@example.com"));
    expect(await list({ cursor: "not-a-real-cursor" })).toEqual({
      ok: false,
      code: "BAD_CURSOR",
    });
  });

  it("is read live: a user disabled after a first call shows as disabled in the next", async () => {
    const a = ok(await create("a@example.com"));
    await complete("a@example.com", a.setupToken, false);
    expect(ok(await list()).items[0]?.status).toBe("enabled");
    ok(await disablePasswordUser("a@example.com", next()));
    expect(ok(await list()).items[0]).toMatchObject({
      status: "disabled",
      version: 3,
    });
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Password users" -
// Identity at creation (unit UP2); T-UP10: the directory lists the person at
// once, and the delete takes the person out of it again.
describe("the directory after a password user is created (T-UP10)", () => {
  it("lists the new person at once with the local: id, the email, the name and the password method, and no last sign-in", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "Ada@Example.com", displayName: "Ada" },
        next(),
      ),
    );
    const { items } = await listIdentitiesBounded();
    const row = items.find((i) => i.oid === user.oid);
    expect(row).toMatchObject({
      oid: user.oid,
      email: "ada@example.com",
      displayName: "Ada",
      authMethod: "password",
      createdAt: NOW.toISOString(),
    });
    expect(row?.lastSignInAt).toBeUndefined();
  });

  it("the listing carries no role, hash, token or reservation of the new person (nothing granted)", async () => {
    ok(
      await createPasswordUser(
        { email: "ada@example.com", displayName: "Ada" },
        next(),
      ),
    );
    const { items } = await listIdentitiesBounded();
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toMatch(FORBIDDEN_WORDS);
    expect(JSON.stringify(items)).not.toMatch(/internal-/);
  });

  it("the delete takes the person out of the directory again", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "ada@example.com", displayName: "Ada" },
        next(),
      ),
    );
    expect(
      (await listIdentitiesBounded()).items.some((i) => i.oid === user.oid),
    ).toBe(true);
    ok(await deletePasswordUser("ada@example.com", next()));
    const { items } = await listIdentitiesBounded();
    expect(items.some((i) => i.oid === user.oid)).toBe(false);
  });
});
