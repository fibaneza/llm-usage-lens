import { pathToFileURL } from "node:url";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  ACCOUNTS_GSI1PK,
  AccountMetaSchema,
  META_SK,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
  accountRegistrySk,
} from "@llm-usage-lens/shared";

import {
  createScriptClient,
  createScriptDocClient,
  log,
  resolveTarget,
} from "./lib/dynamodb-local";

export type BackfillResult = { moved: number; alreadyMoved: number };

// Source: docs/specs/2026-05-15-data-model.md - Access Patterns, PERF-1b,
// *Migration* (PB-D2, PB-D6): moves every AccountMeta onto the registry keys,
// then writes the marker last. DynamoDB Local only (Rule 10.5).
export async function backfillAccountRegistry(
  doc: DynamoDBDocumentClient,
  tableName: string,
): Promise<BackfillResult> {
  let moved = 0;
  let alreadyMoved = 0;
  const pending: {
    key: { PK: unknown; SK: unknown };
    departmentId: string;
    accountId: string;
  }[] = [];
  let startKey: Record<string, unknown> | undefined;

  // Validate every item before the first write: an invalid item stops the run
  // with nothing moved and no marker (Rule 60.17).
  do {
    const page = await doc.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: "SK = :meta AND begins_with(PK, :acct)",
        ExpressionAttributeValues: { ":meta": META_SK, ":acct": "ACCT#" },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const account = AccountMetaSchema.parse(item);
      if (item.gsi1pk === ACCOUNTS_GSI1PK) {
        alreadyMoved += 1;
        continue;
      }
      pending.push({
        key: { PK: item.PK, SK: item.SK },
        departmentId: account.departmentId,
        accountId: account.accountId,
      });
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);

  for (const { key, departmentId, accountId } of pending) {
    try {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: key,
          UpdateExpression: "SET gsi1pk = :pk, gsi1sk = :sk",
          ConditionExpression:
            "attribute_exists(PK) AND (attribute_not_exists(gsi1pk) OR gsi1pk <> :pk)",
          ExpressionAttributeValues: {
            ":pk": ACCOUNTS_GSI1PK,
            ":sk": accountRegistrySk(departmentId, accountId),
          },
        }),
      );
      moved += 1;
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error;
      alreadyMoved += 1;
    }
  }

  await doc.send(
    new PutCommand({
      TableName: tableName,
      Item: { PK: SYSTEM_PK, SK: MIGRATION_ACCOUNT_REGISTRY_SK },
    }),
  );
  return { moved, alreadyMoved };
}

export async function runBackfill(): Promise<BackfillResult> {
  const target = resolveTarget();
  const client = createScriptClient(target);
  try {
    const result = await backfillAccountRegistry(
      createScriptDocClient(client),
      target.tableName,
    );
    log(
      `Account registry backfill on ${target.tableName}: moved ${result.moved}, already moved ${result.alreadyMoved}`,
    );
    return result;
  } finally {
    client.destroy();
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runBackfill().catch((error: unknown) => {
    process.stderr.write(
      `backfill-account-registry failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
