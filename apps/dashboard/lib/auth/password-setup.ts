import "server-only";

import { randomUUID } from "node:crypto";

import {
  completePasswordSetupWrite,
  getPasswordCredential,
  findSetupLink,
} from "@/lib/data/access/password-credentials-store";
import { getPasswordSignIn, sha256Hex } from "@/lib/data/access/password-users";

import { hashPassword } from "./password-hash";
import { checkPassword } from "./password-policy";

// Source: docs/specs/2026-11-10-access-control.md — "Password users" (Setup
// D22, Passwords; no authenticator code, D38), threat T24. An unknown, used or expired
// token gives one generic error; a failed attempt does not consume the token.
export type PasswordSetupInput = {
  token: string;
  password: string;
};

export type PasswordSetupResult =
  | {
      ok: true;
      identity: {
        oid: string;
        tid: "local";
        email: string;
        displayName: string;
        authMethod: "password";
        credentialVersion: number;
      };
    }
  | {
      ok: false;
      code: "INVALID_LINK" | "WEAK_PASSWORD";
    };

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const INVALID_LINK = { ok: false, code: "INVALID_LINK" } as const;

// One validity rule for the preview and the completion: a well-formed token
// whose link is live, an enabled user, password sign-in on.
async function findLiveLink(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) return null;
  const tokenHash = sha256Hex(token);
  const link = await findSetupLink(tokenHash);
  if (
    !link ||
    link.status !== "enabled" ||
    Date.parse(link.expiresAt) <= now.getTime()
  ) {
    return null;
  }
  if (!(await getPasswordSignIn()).enabled) return null;
  return { link, tokenHash };
}

// Read-only: shows the setup page whom the link is for (T25).
// Consumes nothing and counts as no attempt.
export async function previewPasswordSetup(
  token: string,
  deps: { now?: () => Date } = {},
): Promise<{
  email: string;
  displayName: string;
} | null> {
  const now = (deps.now ?? (() => new Date()))();
  const live = await findLiveLink(token, now);
  if (!live) return null;
  return {
    email: live.link.email,
    displayName: live.link.displayName,
  };
}

export async function completePasswordSetup(
  input: PasswordSetupInput,
  deps: { now?: () => Date } = {},
): Promise<PasswordSetupResult> {
  const now = (deps.now ?? (() => new Date()))();
  const live = await findLiveLink(input.token, now);
  if (!live) return INVALID_LINK;
  const { link, tokenHash } = live;

  if (checkPassword(input.password) !== "ok") {
    return { ok: false, code: "WEAK_PASSWORD" };
  }

  const written = await completePasswordSetupWrite(
    {
      email: link.email,
      tokenHash,
      passwordHash: await hashPassword(input.password),
    },
    {
      actor: link.oid,
      requestId: randomUUID(),
      now,
      sequence: { next: 0 },
    },
  );
  if (!written.ok) return INVALID_LINK;
  // The version after the write, as stored (a concurrent change may have moved it).
  const after = await getPasswordCredential(link.email);
  if (!after) return INVALID_LINK;
  return {
    ok: true,
    identity: {
      oid: link.oid,
      tid: "local",
      email: link.email,
      displayName: link.displayName,
      authMethod: "password",
      credentialVersion: after.credentialVersion,
    },
  };
}
