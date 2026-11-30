// Test-only helpers for the R2b-2 password-user suites (not imported by
// production code). Low-entropy fake values only (gitleaks).
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { TEST_TABLE_NAME, testDoc } from "@/test/support/test-support";

// Local copies of the key shapes: only lib/data/access/** may import access/keys (structure suite).
const META_SK = "META";
const localUserPk = (email: string): string =>
  `LOCALUSER#${email.toLowerCase()}`;

export const GOOD_PASSWORD = "correct horse battery staple";
export const OTHER_PASSWORD = "another sturdy passphrase here";
// Legacy stored authenticator secret (Access Control D38: never read, removed at sign-in).
export const LEGACY_TOTP_CIPHER = "ct:legacy-cipher-for-d38";
export const TENANT = "11111111-1111-4111-8111-111111111111";
export const FOREIGN_TENANT = "22222222-2222-4222-8222-222222222222";
export const ENTRA_ISSUER = `https://login.microsoftonline.com/${TENANT}/v2.0`;

// Access Control D38: seeds the attributes an old enrolment left on the
// LOCALUSER item, to prove they are ignored and then removed.
export async function seedLegacyTotp(email: string): Promise<void> {
  await testDoc().send(
    new UpdateCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: localUserPk(email), SK: META_SK },
      UpdateExpression: "SET totpCipher = :c, totpLastStep = :s",
      ExpressionAttributeValues: { ":c": LEGACY_TOTP_CIPHER, ":s": 1 },
    }),
  );
}

export async function readLocalUserItem(
  email: string,
): Promise<Record<string, unknown> | undefined> {
  const out = await testDoc().send(
    new GetCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: localUserPk(email), SK: META_SK },
    }),
  );
  return out.Item;
}
