import "server-only";

import {
  changePasswordWrite,
  getPasswordCredential,
  reservePasswordAttempt,
} from "@/lib/data/access/password-credentials-store";
import type { AuditContext } from "@/lib/data/access/result";
import { getPasswordSignIn } from "@/lib/data/access/password-users";

import { hashPassword, verifyPassword } from "./password-hash";
import { checkPassword } from "./password-policy";

// Source: docs/specs/2026-11-10-access-control.md - "Password users"
// (Passwords, Sign-in lockout shared with sign-in, SSO binding; no authenticator
// code, D38), threat T23. A weak new password is refused before any
// credential is checked, so it does not count as a failed attempt.
// Every credential failure is the same DENIED.
export type PasswordChangeResult =
  | { ok: true }
  | { ok: false; code: "WEAK_PASSWORD" | "SSO_BOUND" | "DENIED" };

const DENIED = { ok: false, code: "DENIED" } as const;

export async function changeOwnPassword(
  input: {
    oid: string;
    email: string;
    currentPassword: string;
    newPassword: string;
    signedInAt?: number;
  },
  ctx: AuditContext,
): Promise<PasswordChangeResult> {
  if (checkPassword(input.newPassword) !== "ok") {
    return { ok: false, code: "WEAK_PASSWORD" };
  }
  const email = input.email.toLowerCase();
  const now = ctx.now;

  const [switchState, credential] = await Promise.all([
    getPasswordSignIn(),
    getPasswordCredential(email),
  ]);
  if (credential?.oid === input.oid && credential.status === "sso-bound") {
    return { ok: false, code: "SSO_BOUND" };
  }
  const usable =
    switchState.enabled &&
    credential !== null &&
    credential.oid === input.oid &&
    credential.status === "enabled" &&
    credential.passwordHash !== undefined
      ? credential
      : null;
  if (!usable) {
    await verifyPassword(input.currentPassword, null);
    return DENIED;
  }

  if (!(await reservePasswordAttempt(email, now)).allowed) {
    await verifyPassword(input.currentPassword, null);
    return DENIED;
  }
  if (
    !(await verifyPassword(input.currentPassword, usable.passwordHash ?? null))
  ) {
    return DENIED;
  }

  const written = await changePasswordWrite(
    {
      email,
      passwordHash: await hashPassword(input.newPassword),
      ...(input.signedInAt !== undefined
        ? { signedInAt: input.signedInAt }
        : {}),
    },
    ctx,
  );
  return written.ok ? { ok: true } : DENIED;
}
