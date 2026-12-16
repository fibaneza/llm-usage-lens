import "server-only";

import { z } from "zod";

import {
  getPasswordCredential,
  reservePasswordAttempt,
  resetPasswordFailures,
} from "@/lib/data/access/password-credentials-store";
import { getPasswordSignIn } from "@/lib/data/access/password-users";

import { verifyPassword } from "./password-hash";
import { recordSecurityEvent } from "./security-events";

// Source: docs/specs/2026-11-10-access-control.md — "Password users" (Sign-in,
// Alongside Entra D24; no authenticator code, D38), threats T7, T23, T28. Every refusal is
// the same generic null; an unknown or unusable user runs the same Argon2id
// work against a dummy hash. Lockout is per user and persisted (5 -> 15 min).
export type PasswordIdentity = {
  oid: string;
  tid: "local";
  email: string;
  displayName: string;
  authMethod: "password";
  credentialVersion: number;
};

const CredentialsSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(256),
});

export async function authorizePasswordUser(
  credentials: unknown,
  deps: { now?: () => Date } = {},
): Promise<PasswordIdentity | null> {
  const parsed = CredentialsSchema.safeParse(credentials);
  if (!parsed.success) return null;
  const { password } = parsed.data;
  const email = parsed.data.email.toLowerCase();
  const now = (deps.now ?? (() => new Date()))();

  const [switchState, credential] = await Promise.all([
    getPasswordSignIn(),
    getPasswordCredential(email),
  ]);
  const usable =
    switchState.enabled &&
    credential !== null &&
    credential.status === "enabled" &&
    credential.passwordHash !== undefined
      ? credential
      : null;
  if (!usable) {
    await verifyPassword(password, null);
    return null;
  }

  const reservation = await reservePasswordAttempt(email, now);
  if (!reservation.allowed) {
    await verifyPassword(password, null);
    await recordSecurityEvent({
      action: "auth.password.lockout",
      result: "failed",
      oid: usable.oid,
      at: now.toISOString(),
    });
    return null;
  }

  if (!(await verifyPassword(password, usable.passwordHash ?? null))) {
    await recordSecurityEvent({
      action: "auth.password.failure",
      result: "failed",
      oid: usable.oid,
      at: now.toISOString(),
    });
    return null;
  }

  await resetPasswordFailures(email);
  return {
    oid: usable.oid,
    tid: "local",
    email: usable.email,
    displayName: usable.displayName,
    authMethod: "password",
    credentialVersion: usable.credentialVersion,
  };
}
