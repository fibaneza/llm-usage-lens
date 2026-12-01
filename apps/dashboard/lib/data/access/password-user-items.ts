import "server-only";

import { randomUUID } from "node:crypto";

import { getTableName } from "@/lib/dynamodb";

import type { TransactItem } from "./audit";
import {
  IDENTS_GSI1PK,
  LOCALUSERS_GSI1PK,
  META_SK,
  OWNER_SK,
  identPk,
  localUserPk,
  ssoExpectPk,
  usageKeyPk,
} from "./keys";

// Source: docs/specs/2026-11-10-access-control.md - "Password users" (Identity
// at creation) and "Approve without a sign-in" (unit AP1): the transaction
// items that write a person's user record, UPN reservation and identity. Kept
// apart from password-users.ts so the accept write (pending.ts) can reuse them
// without importing the sign-in sync (no import cycle).
export const userKey = (email: string) => ({
  PK: localUserPk(email),
  SK: META_SK,
});

export const reservationPut = (
  kind: "OID" | "UPN",
  value: string,
  email: string,
): TransactItem => ({
  Put: {
    TableName: getTableName(),
    Item: { PK: ssoExpectPk(kind, value), SK: OWNER_SK, email },
    ConditionExpression: "attribute_not_exists(PK)",
  },
});

// Access Control - Password users, Identity at creation (T-UP10): the
// directory record, shaped as the first password sign-in writes it
// (lib/data/identity.ts upsertIdentity), with no `lastSignInAt`. It grants
// nothing: roles, team and scopes are read from their own items.
export const identityPut = (
  oid: string,
  email: string,
  displayName: string,
  now: string,
): TransactItem => ({
  Put: {
    TableName: getTableName(),
    Item: {
      PK: identPk(oid),
      SK: META_SK,
      gsi1pk: IDENTS_GSI1PK,
      gsi1sk: identPk(oid),
      oid,
      tid: "local",
      email,
      displayName,
      authMethod: "password",
      lastSeenRoles: [],
      version: 1,
      createdAt: now,
    },
    ConditionExpression: "attribute_not_exists(PK)",
  },
});

// Access Control - Approve without a sign-in (unit AP1, D-AP-1, D-AP-6): the
// person's records, written inside the accept transaction. A user record with
// status "no-sign-in" and no credential field of any kind (no hash, no setup
// link, no credential version), the UPN reservation, the identity (no
// `lastSignInAt`) and a check that the email's usage key is unowned.
export function noSignInPersonItems(
  input: { email: string; displayName: string },
  now: Date,
): { oid: string; items: TransactItem[] } {
  const email = input.email.toLowerCase();
  const oid = `local:${randomUUID()}`;
  const at = now.toISOString();
  const key = userKey(email);
  return {
    oid,
    items: [
      {
        Put: {
          TableName: getTableName(),
          Item: {
            ...key,
            gsi1pk: LOCALUSERS_GSI1PK,
            gsi1sk: key.PK,
            email,
            oid,
            tid: "local",
            displayName: input.displayName,
            status: "no-sign-in",
            version: 1,
            sso: { expectedUpn: email },
            createdAt: at,
            updatedAt: at,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      reservationPut("UPN", email, email),
      identityPut(oid, email, input.displayName, at),
      {
        ConditionCheck: {
          TableName: getTableName(),
          Key: { PK: usageKeyPk(email), SK: OWNER_SK },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
  };
}
