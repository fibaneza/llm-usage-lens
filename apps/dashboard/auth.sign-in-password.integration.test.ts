import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);

import {
  GOOD_PASSWORD,
  OTHER_PASSWORD,
} from "@/test/support/password-test-support";
import { NOW, ctxAt, ok } from "@/test/support/access-test-support";
import {
  createPasswordUser,
  disablePasswordUser,
  userKey,
} from "@/lib/data/access/password-users";
import { grantRole } from "@/lib/data/access/role-grants";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  putRaw,
  testDoc,
} from "@/test/support/test-support";
import { completePasswordSetup } from "@/lib/auth/password-setup";
import { createPasswordProvider } from "@/lib/auth/password-providers";

// Source: Access Control D38 and "Authenticator codes removed (unit AU1)"
// (T-AU1); Design System - Sign-in page, "The forms (unit SI1)" T-SI4; Access
// Control - Password users (Sign-in), threats T20, T23. The refusal cases of
// authorizePasswordUser itself (unknown, wrong password, lockout, dummy hash) are proved in
// lib/auth/password-credentials.integration.test.ts; this file adds only what
// the sign-in form relies on: the field names the action sends reach the
// provider's authorize, and the provider returns the one same null for every
// refusal, including an SSO-bound user (not covered there).
const ctx = ctxAt();
let seq = 0;

beforeAll(ensureTestTable);
beforeEach(clearTable);

type Provider = {
  options?: {
    credentials?: Record<string, unknown>;
    authorize?: (c: unknown) => Promise<unknown>;
  };
};
function provider() {
  const p = createPasswordProvider() as Provider;
  const authorize = p.options?.authorize;
  if (!authorize) throw new Error("password provider has no authorize");
  return { authorize, credentials: p.options?.credentials ?? {} };
}

async function activeUser(opts: { privileged?: boolean } = {}) {
  seq += 1;
  const email = `si1user${seq}@example.com`;
  const { user, setupToken } = ok(
    await createPasswordUser({ email, displayName: "Test User" }, ctx),
  );
  if (opts.privileged) {
    ok(
      await grantRole(
        { oid: user.oid, role: "internal-admin", reason: "seed" },
        ctx,
      ),
    );
  }
  const done = await completePasswordSetup(
    { token: setupToken, password: GOOD_PASSWORD },
    { now: () => NOW },
  );
  expect(done.ok).toBe(true);
  return { user, email };
}

describe(
  "password provider as the sign-in form drives it",
  { timeout: 60_000 },
  () => {
    it("takes only the field names email and password that the action sends (D38, T-AU1)", () => {
      expect(Object.keys(provider().credentials).sort()).toEqual([
        "email",
        "password",
      ]);
    });

    it("returns the Auth.js user for the right email and password (T-SI3)", async () => {
      const { user, email } = await activeUser();
      expect(
        await provider().authorize({
          email,
          password: GOOD_PASSWORD,
        }),
      ).toMatchObject({ id: user.oid, email, authMethod: "password" });
    });

    it("signs a privileged user in with the password alone, and ignores a supplied code (D38, T-AU1)", async () => {
      const { user, email } = await activeUser({ privileged: true });
      const { authorize } = provider();
      expect(await authorize({ email, password: GOOD_PASSWORD })).toMatchObject(
        { id: user.oid },
      );
      expect(
        await authorize({ email, password: GOOD_PASSWORD, totp: "000000" }),
      ).toMatchObject({ id: user.oid });
    });

    // T-SI4, T20, T23: every cause is the same null.
    it("returns the same null for an unknown, disabled, SSO-bound or locked user and a wrong password (T-SI4, T20, T23)", async () => {
      const { authorize } = provider();
      const attempt = (email: string, password: string) =>
        authorize({ email, password });
      const refusals: unknown[] = [];

      refusals.push(await attempt("nobody@example.com", GOOD_PASSWORD));

      const disabled = await activeUser();
      ok(await disablePasswordUser(disabled.email, ctx));
      refusals.push(await attempt(disabled.email, GOOD_PASSWORD));

      const bound = await activeUser();
      const stored = await testDoc().send(
        new GetCommand({
          TableName: TEST_TABLE_NAME,
          Key: userKey(bound.email),
        }),
      );
      await putRaw({ ...(stored.Item ?? {}), status: "sso-bound" });
      refusals.push(await attempt(bound.email, GOOD_PASSWORD));

      const wrongPassword = await activeUser();
      refusals.push(await attempt(wrongPassword.email, OTHER_PASSWORD));

      const locked = await activeUser();
      for (let i = 0; i < 5; i += 1) {
        await attempt(locked.email, OTHER_PASSWORD);
      }
      refusals.push(await attempt(locked.email, GOOD_PASSWORD));

      expect(refusals).toEqual([null, null, null, null, null]);
    });
  },
);
