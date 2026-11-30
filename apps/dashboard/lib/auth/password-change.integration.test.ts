import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GOOD_PASSWORD,
  OTHER_PASSWORD,
  readLocalUserItem,
  seedLegacyTotp,
} from "@/test/support/password-test-support";
import { NOW, ctxAt, ok } from "@/test/support/access-test-support";
import { getPasswordCredential } from "@/lib/data/access/password-credentials-store";
import { createPasswordUser } from "@/lib/data/access/password-users";
import { grantRole } from "@/lib/data/access/role-grants";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);

import { changeOwnPassword } from "@/lib/auth/password-change";
import { completePasswordSetup } from "@/lib/auth/password-setup";

// Source: docs/specs/2026-11-10-access-control.md - "Password users"
// (Passwords: a signed-in user changes their own password), D29: a successful change raises the credentialVersion
// (older sessions end) and records the changing session's `signedInAt` so that
// one session is re-keyed by the jwt callback and stays signed in. Assumed API:
// changeOwnPassword({ oid, email, currentPassword, newPassword,
//   signedInAt? } (Access Control D38: no authenticator code), ctx) - `signedInAt` is the session's epoch-seconds sign-in
// time (session.user.signedInAt).
const ctx = ctxAt();
const EMAIL = "alice@example.com";
const SIGNED_IN_AT = 1_793_000_000;

beforeAll(ensureTestTable);
beforeEach(clearTable);

async function activeUser() {
  const { user, setupToken } = ok(
    await createPasswordUser({ email: EMAIL, displayName: "Alice" }, ctx),
  );
  const done = await completePasswordSetup(
    { token: setupToken, password: GOOD_PASSWORD },
    { now: () => NOW },
  );
  expect(done.ok).toBe(true);
  return user;
}

describe(
  "changeOwnPassword and the credentialVersion (F7)",
  {
    timeout: 60_000,
  },
  () => {
    it("raises the version by 1 and stores the session's signedInAt on success", async () => {
      const user = await activeUser();
      const before = (await getPasswordCredential(EMAIL))?.credentialVersion;
      const result = await changeOwnPassword(
        {
          oid: user.oid,
          email: EMAIL,
          currentPassword: GOOD_PASSWORD,
          newPassword: OTHER_PASSWORD,
          signedInAt: SIGNED_IN_AT,
        },
        ctx,
      );
      expect(result).toEqual({ ok: true });
      const after = await getPasswordCredential(EMAIL);
      expect(after?.credentialVersion).toBe((before ?? 0) + 1);
      expect(after?.selfChangeSignedInAt).toBe(SIGNED_IN_AT);
    });

    it.each([
      ["a wrong current password", GOOD_PASSWORD + "x", OTHER_PASSWORD],
      ["a weak new password", GOOD_PASSWORD, "short"],
    ])(
      "leaves the version and marker alone on %s",
      async (_n, current, next) => {
        const user = await activeUser();
        const before = await getPasswordCredential(EMAIL);
        const result = await changeOwnPassword(
          {
            oid: user.oid,
            email: EMAIL,
            currentPassword: current,
            newPassword: next,
            signedInAt: SIGNED_IN_AT,
          },
          ctx,
        );
        expect(result.ok).toBe(false);
        const after = await getPasswordCredential(EMAIL);
        expect(after?.credentialVersion).toBe(before?.credentialVersion);
        expect(after?.selfChangeSignedInAt).toBeUndefined();
      },
    );

    // D38 / T-AU3: the current password alone; a stored secret goes with the change.
    it("changes with the current password alone for an internal-admin, ignoring a totp key", async () => {
      const user = await activeUser();
      ok(
        await grantRole(
          { oid: user.oid, role: "internal-admin", reason: "r" },
          ctx,
        ),
      );
      const result = await changeOwnPassword(
        {
          oid: user.oid,
          email: EMAIL,
          currentPassword: GOOD_PASSWORD,
          newPassword: OTHER_PASSWORD,
          signedInAt: SIGNED_IN_AT,
          totp: "000000",
        } as never,
        ctx,
      );
      expect(result).toEqual({ ok: true });
    });

    it("removes a stored secret and its last step in the change (Access Control D38)", async () => {
      const user = await activeUser();
      await seedLegacyTotp(EMAIL);
      expect(await readLocalUserItem(EMAIL)).toHaveProperty("totpCipher");
      expect(
        await changeOwnPassword(
          {
            oid: user.oid,
            email: EMAIL,
            currentPassword: GOOD_PASSWORD,
            newPassword: OTHER_PASSWORD,
            signedInAt: SIGNED_IN_AT,
          },
          ctx,
        ),
      ).toEqual({ ok: true });
      const item = await readLocalUserItem(EMAIL);
      expect(item).not.toHaveProperty("totpCipher");
      expect(item).not.toHaveProperty("totpLastStep");
    });

    it("keeps a stored secret when the change is refused (wrong current password)", async () => {
      const user = await activeUser();
      await seedLegacyTotp(EMAIL);
      const result = await changeOwnPassword(
        {
          oid: user.oid,
          email: EMAIL,
          currentPassword: GOOD_PASSWORD + "x",
          newPassword: OTHER_PASSWORD,
          signedInAt: SIGNED_IN_AT,
        },
        ctx,
      );
      expect(result.ok).toBe(false);
      expect(await readLocalUserItem(EMAIL)).toHaveProperty("totpCipher");
    });
  },
);
