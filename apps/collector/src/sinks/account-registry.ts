import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  ACCOUNTS_GSI1PK,
  AccountMetaSchema,
  GSI1_NAME,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
} from "@llm-usage-lens/shared";
import type { AccountMeta } from "@llm-usage-lens/shared";

import type { AccountRegistry } from "../ports";

export class AccountRegistryNotMigratedError extends Error {
  constructor() {
    super("account registry not migrated: run the PERF-1b backfill");
    this.name = "AccountRegistryNotMigratedError";
  }
}

// Source: docs/specs/2026-05-15-system-architecture.md - "The registry read
// (unit CL6, 2026-12-01)": a marker GetItem on every call, then a Query on
// the accounts index, looping on LastEvaluatedKey (Rule 20.6). Never a Scan.
export function createAccountRegistry(options: {
  client: DynamoDBDocumentClient;
  tableName: string;
  pageSize?: number;
}): AccountRegistry {
  const { client, tableName, pageSize } = options;
  return {
    async activeAccounts() {
      const marker = await client.send(
        new GetCommand({
          TableName: tableName,
          Key: { PK: SYSTEM_PK, SK: MIGRATION_ACCOUNT_REGISTRY_SK },
        }),
      );
      if (!marker.Item) throw new AccountRegistryNotMigratedError();
      const accounts: AccountMeta[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await client.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: GSI1_NAME,
            KeyConditionExpression: "gsi1pk = :pk",
            ExpressionAttributeValues: { ":pk": ACCOUNTS_GSI1PK },
            ExclusiveStartKey: startKey,
            ...(pageSize ? { Limit: pageSize } : {}),
          }),
        );
        for (const item of page.Items ?? []) {
          const account = AccountMetaSchema.parse(item);
          if (account.active) accounts.push(account);
        }
        startKey = page.LastEvaluatedKey;
      } while (startKey);
      return accounts;
    },
  };
}
