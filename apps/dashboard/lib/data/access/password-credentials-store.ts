import "server-only";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { OWNER_SK, setupLinkPk } from "./keys";
import { userKey } from "./password-users";
import type { AccessResult, AuditContext } from "./result";
import { commitAudited, getItem } from "./store";

// Source: docs/specs/2026-11-10-access-control.md — "Password users" (Setup
// D22, Passwords, Sign-in lockout; no authenticator code, D38), threats T23, T24.
// The only module that reads or writes a password hash or a setup-token hash; lib/auth calls these and never sees a key or an item.
const LOCK_AFTER_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

export type PasswordCredential = {
  email: string;
  oid: string;
  displayName: string;
  status: "enabled" | "disabled" | "sso-bound" | "no-sign-in";
  passwordHash?: string;
  // Spec - Password users, Credential version (D29): absent reads as 0.
  credentialVersion: number;
  selfChangeSignedInAt?: number;
};

const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;

function toCredential(item: Record<string, unknown>): PasswordCredential {
  const passwordHash = str(item.passwordHash);
  return {
    email: String(item.email),
    oid: String(item.oid),
    displayName: String(item.displayName),
    status: item.status as PasswordCredential["status"],
    ...(passwordHash ? { passwordHash } : {}),
    credentialVersion:
      typeof item.credentialVersion === "number" ? item.credentialVersion : 0,
    ...(typeof item.selfChangeSignedInAt === "number"
      ? { selfChangeSignedInAt: item.selfChangeSignedInAt }
      : {}),
  };
}

export async function getPasswordCredential(
  email: string,
): Promise<PasswordCredential | null> {
  const key = userKey(email);
  const item = await getItem(key.PK, key.SK);
  return item ? toCredential(item) : null;
}

export type SetupLink = PasswordCredential & { expiresAt: string };

// A token hash resolves to its user only while the user still holds that hash
// (a reset or delete invalidates the older link, T24).
export async function findSetupLink(
  tokenHash: string,
): Promise<SetupLink | null> {
  const link = await getItem(setupLinkPk(tokenHash), OWNER_SK);
  const email = str(link?.email);
  if (!email) return null;
  const key = userKey(email);
  const item = await getItem(key.PK, key.SK);
  const expiresAt = str(item?.setupExpiresAt);
  if (!item || item.setupTokenHash !== tokenHash || !expiresAt) return null;
  return { ...toCredential(item), expiresAt };
}

export async function completePasswordSetupWrite(
  input: {
    email: string;
    tokenHash: string;
    passwordHash: string;
  },
  ctx: AuditContext,
): Promise<AccessResult<void>> {
  const result = await commitAudited({
    items: [
      {
        Update: {
          TableName: getTableName(),
          Key: userKey(input.email),
          UpdateExpression: `SET passwordHash = :p, updatedAt = :now, failedAttempts = :zero ADD version :one, credentialVersion :one REMOVE setupTokenHash, setupExpiresAt, lockedUntil, selfChangeSignedInAt, totpCipher, totpLastStep`,
          ConditionExpression: "setupTokenHash = :h",
          ExpressionAttributeValues: {
            ":p": input.passwordHash,
            ":h": input.tokenHash,
            ":now": ctx.now.toISOString(),
            ":zero": 0,
            ":one": 1,
          },
        },
      },
      {
        Delete: {
          TableName: getTableName(),
          Key: { PK: setupLinkPk(input.tokenHash), SK: OWNER_SK },
          ConditionExpression: "attribute_exists(PK)",
        },
      },
    ],
    audit: {
      action: "localuser.update",
      target: { type: "identity", id: ctx.actor },
    },
    ctx,
  });
  return result.ok ? { ok: true, value: undefined } : result;
}

// Spec - Password users (Passwords): a signed-in password user changes their
// own password. The condition keeps a user disabled or bound to Entra since the
// check from being written; success also clears the failure count (Sign-in).
export async function changePasswordWrite(
  input: { email: string; passwordHash: string; signedInAt?: number },
  ctx: AuditContext,
): Promise<AccessResult<void>> {
  const result = await commitAudited({
    items: [
      {
        Update: {
          TableName: getTableName(),
          Key: userKey(input.email),
          UpdateExpression: `SET passwordHash = :p, updatedAt = :now, failedAttempts = :zero${
            input.signedInAt !== undefined
              ? ", selfChangeSignedInAt = :sia"
              : ""
          } ADD version :one, credentialVersion :one REMOVE lockedUntil, totpCipher, totpLastStep${
            input.signedInAt === undefined ? ", selfChangeSignedInAt" : ""
          }`,
          ConditionExpression:
            "attribute_exists(PK) AND #s = :enabled AND attribute_exists(passwordHash)",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: {
            ":p": input.passwordHash,
            ":now": ctx.now.toISOString(),
            ":zero": 0,
            ":one": 1,
            ":enabled": "enabled",
            ...(input.signedInAt !== undefined
              ? { ":sia": input.signedInAt }
              : {}),
          },
        },
      },
    ],
    audit: {
      action: "localuser.update",
      target: { type: "identity", id: ctx.actor },
    },
    ctx,
  });
  return result.ok ? { ok: true, value: undefined } : result;
}

async function lockUser(email: string, now: Date): Promise<void> {
  await getDocumentClient().send(
    new UpdateCommand({
      TableName: getTableName(),
      Key: userKey(email),
      UpdateExpression: "SET lockedUntil = :until, failedAttempts = :zero",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: {
        ":until": new Date(now.getTime() + LOCK_MS).toISOString(),
        ":zero": 0,
      },
    }),
  );
}

// Atomic ADD shared by every task (spec — Sign-in). The attempt that reaches
// the limit still verifies; the lock refuses the next ones for 15 minutes.
export async function reservePasswordAttempt(
  email: string,
  now: Date,
): Promise<{ allowed: boolean }> {
  try {
    const res = await getDocumentClient().send(
      new UpdateCommand({
        TableName: getTableName(),
        Key: userKey(email),
        UpdateExpression: "ADD failedAttempts :one",
        ConditionExpression:
          "attribute_exists(PK) AND (attribute_not_exists(lockedUntil) OR lockedUntil <= :now) AND (attribute_not_exists(failedAttempts) OR failedAttempts < :limit)",
        ExpressionAttributeValues: {
          ":one": 1,
          ":now": now.toISOString(),
          ":limit": LOCK_AFTER_FAILURES,
        },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    if (Number(res.Attributes?.failedAttempts ?? 0) >= LOCK_AFTER_FAILURES) {
      await lockUser(email, now);
    }
    return { allowed: true };
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
    const key = userKey(email);
    const item = await getItem(key.PK, key.SK);
    const until = str(item?.lockedUntil);
    const locked = until !== undefined && until > now.toISOString();
    if (
      item &&
      !locked &&
      Number(item.failedAttempts ?? 0) >= LOCK_AFTER_FAILURES
    ) {
      await lockUser(email, now);
    }
    return { allowed: false };
  }
}

export async function resetPasswordFailures(email: string): Promise<void> {
  await getDocumentClient().send(
    new UpdateCommand({
      TableName: getTableName(),
      Key: userKey(email),
      // D38: a stored authenticator secret and last step are deleted at the
      // next successful sign-in (REMOVE of an absent attribute is a no-op).
      UpdateExpression:
        "SET failedAttempts = :zero REMOVE lockedUntil, totpCipher, totpLastStep",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":zero": 0 },
    }),
  );
}
