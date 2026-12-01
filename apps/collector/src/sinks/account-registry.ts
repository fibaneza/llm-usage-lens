import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { AccountMetaSchema, META_SK } from "@llm-usage-lens/shared";
import type { AccountMeta } from "@llm-usage-lens/shared";

import type { AccountRegistry } from "../ports";

// Source: docs/specs/2026-05-15-system-architecture.md - "Lambda Collector
// Flow" step 1 (every AccountMeta with active: true) and
// docs/specs/2026-05-15-data-model.md - "Entity: AccountMeta" / Access
// Patterns: the account list is a filtered scan until PERF-1b, and every read
// loops on LastEvaluatedKey (Rule 20.6).
export function createAccountRegistry(options: {
  client: DynamoDBDocumentClient;
  tableName: string;
  pageSize?: number;
}): AccountRegistry {
  const { client, tableName, pageSize } = options;
  return {
    async activeAccounts() {
      const accounts: AccountMeta[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await client.send(
          new ScanCommand({
            TableName: tableName,
            FilterExpression: "begins_with(PK, :acct) AND SK = :meta",
            ExpressionAttributeValues: { ":acct": "ACCT#", ":meta": META_SK },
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
