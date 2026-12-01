// Test-only helpers for the AP1 suites (Access Control - "Approve without a
// sign-in", D-AP-1, D-AP-3). Not imported by production code. They write what
// the spec says Approve writes, through raw puts, so a suite can start from a
// person who has no sign-in before the production write exists. Key shapes are
// local copies (only lib/data/access/** imports access/keys). Placeholder ids
// and emails only (Rule 50.9).
import {
  DeleteCommand,
  GetCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

import { TEST_TABLE_NAME, putRaw, testDoc } from "@/test/support/test-support";

const SEED_AT = "2026-01-02T03:04:05.000Z";
let counter = 0;

export type NoSignInSeed = {
  displayName?: string;
  // The user record's status: "no-sign-in" (default), "sso-bound", "enabled", "disabled".
  status?: "no-sign-in" | "sso-bound" | "enabled" | "disabled";
  // The identity record's method: "password" (default), "master", "local" (dev login).
  authMethod?: "password" | "master" | "local";
  expectedUpn?: string;
  // Omit the user record (an identity with a matching email but no record).
  withoutUserRecord?: boolean;
};

// A person with a record and no Entra sign-in: the `local:` identity, the user
// record keyed by the sign-in email (no credential field), the UPN reservation.
export async function seedNoSignInPerson(
  emailInput: string,
  over: NoSignInSeed = {},
): Promise<string> {
  const email = emailInput.toLowerCase();
  counter += 1;
  const oid = `local:00000000-0000-4000-8000-${String(900000 + counter).padStart(12, "0")}`;
  const expectedUpn = (over.expectedUpn ?? email).toLowerCase();
  const displayName = over.displayName ?? `Person ${counter}`;
  const status = over.status ?? "no-sign-in";
  await putRaw({
    PK: `IDENT#${oid}`,
    SK: "META",
    gsi1pk: "IDENTS",
    gsi1sk: `IDENT#${oid}`,
    oid,
    tid: "local",
    email,
    displayName,
    authMethod: over.authMethod ?? "password",
    lastSeenRoles: [],
    version: 1,
    createdAt: SEED_AT,
  });
  if (over.withoutUserRecord) return oid;
  await putRaw({
    PK: `LOCALUSER#${email}`,
    SK: "META",
    gsi1pk: "LOCALUSERS",
    gsi1sk: `LOCALUSER#${email}`,
    email,
    oid,
    tid: "local",
    displayName,
    status,
    version: 1,
    sso:
      status === "sso-bound"
        ? { expectedUpn, tid: "11111111-1111-4111-8111-111111111111", oid }
        : { expectedUpn },
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
  });
  if (status !== "sso-bound") {
    await putRaw({
      PK: `SSOEXPECT#UPN#${expectedUpn}`,
      SK: "OWNER",
      email,
    });
  }
  return oid;
}

const get = async (PK: string, SK: string) =>
  (
    await testDoc().send(
      new GetCommand({ TableName: TEST_TABLE_NAME, Key: { PK, SK } }),
    )
  ).Item;

export const readUserRecord = (email: string) =>
  get(`LOCALUSER#${email.toLowerCase()}`, "META");
export const readIdentityMeta = (oid: string) => get(`IDENT#${oid}`, "META");
export const readUpnReservation = (upn: string) =>
  get(`SSOEXPECT#UPN#${upn.toLowerCase()}`, "OWNER");

// The credential fields a person without a sign-in must never carry (D-AP-1).
export const CREDENTIAL_FIELDS = [
  "passwordHash",
  "setupTokenHash",
  "setupExpiresAt",
  "credentialVersion",
  "totpCipher",
  "totpLastStep",
] as const;

// Every `local:` identity record whose email is `email` (one person, not two).
export async function localIdentitiesWithEmail(
  emailInput: string,
): Promise<Record<string, unknown>[]> {
  const email = emailInput.toLowerCase();
  const found: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await testDoc().send(
      new ScanCommand({
        TableName: TEST_TABLE_NAME,
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      if (
        item.SK === "META" &&
        String(item.PK).startsWith("IDENT#local:") &&
        item.email === email
      ) {
        found.push(item);
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return found;
}

// Unit AP2 (Access Control - "Approve a person the app already holds"): a
// person created before unit UP2 has a user record and no identity record
// ("nothing is backfilled"). `removeIdentityRecord` makes any seeded person so.
export const removeIdentityRecord = (oid: string) =>
  testDoc().send(
    new DeleteCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: `IDENT#${oid}`, SK: "META" },
    }),
  );

// A user record keyed by `email` (status "enabled" by default, as a pre-UP2
// password user) with no identity record. Returns the record's own `local:` id.
export async function seedRecordWithoutIdentity(
  email: string,
  over: NoSignInSeed = {},
): Promise<string> {
  const oid = await seedNoSignInPerson(email, { status: "enabled", ...over });
  await removeIdentityRecord(oid);
  return oid;
}

// The invite item of a key (a pending affiliation): `bumpInviteVersion` raises
// its version as a concurrent edit would; `removeInviteItem` deletes it.
export const bumpInviteVersion = (key: string) =>
  testDoc().send(
    new UpdateCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: `PENDING#${key.toLowerCase()}`, SK: "AFFILIATION" },
      UpdateExpression: "SET version = version + :one",
      ExpressionAttributeValues: { ":one": 1 },
    }),
  );
export const removeInviteItem = (key: string) =>
  testDoc().send(
    new DeleteCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: `PENDING#${key.toLowerCase()}`, SK: "AFFILIATION" },
    }),
  );
