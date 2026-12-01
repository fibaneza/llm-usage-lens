import { BatchWriteCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  DailyRollupItemSchema,
  SYNC_SK,
  SYSTEM_PK,
  SyncStatusSchema,
} from "@llm-usage-lens/shared";
import type { DailyRollupItem, SyncStatus } from "@llm-usage-lens/shared";

import type { RollupSink } from "../ports";

// Source: docs/specs/2026-05-15-system-architecture.md - "Lambda Collector
// Flow" steps 6-7 and "Collector code layout" - Writes (BatchWriteItem, 25
// items a batch, unprocessed items sent again a bounded number of times with
// a growing wait, DailyRollupItemSchema first; T-CL17); Platform - Data
// isolation: the collector writes only ACCT#* rollups and the SYSTEM sync
// status.
const BATCH_SIZE = 25;
const ROLLUP_PK_PREFIX = "ACCT#";
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_DELAY_MS = 100;

export type RollupWriterOptions = {
  client: DynamoDBDocumentClient;
  tableName: string;
  /** Total sends per batch, the first included. */
  maxAttempts?: number;
  /** The wait before the second send; it doubles for each further one. */
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createRollupWriter(options: RollupWriterOptions): RollupSink {
  const {
    client,
    tableName,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    sleep = realSleep,
  } = options;

  async function writeBatch(items: readonly DailyRollupItem[]) {
    let pending: unknown[] = items.map((Item) => ({ PutRequest: { Item } }));
    for (let attempt = 1; ; attempt += 1) {
      const response = await client.send(
        new BatchWriteCommand({
          RequestItems: { [tableName]: pending as never },
        }),
      );
      pending = response.UnprocessedItems?.[tableName] ?? [];
      if (pending.length === 0) return;
      if (attempt >= maxAttempts) {
        throw new Error(
          `${pending.length} rollup items still unprocessed after ${maxAttempts} attempts`,
        );
      }
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }

  return {
    async writeRollups(items) {
      const valid = items.map((item) => {
        const parsed = DailyRollupItemSchema.parse(item);
        // The key guard: nothing but account rollups is ever written here.
        if (!parsed.PK.startsWith(ROLLUP_PK_PREFIX)) {
          throw new Error("Refusing to write an item outside ACCT# rollups");
        }
        return parsed;
      });
      for (let i = 0; i < valid.length; i += BATCH_SIZE) {
        await writeBatch(valid.slice(i, i + BATCH_SIZE));
      }
    },

    async writeSyncStatus(status: SyncStatus) {
      const valid = SyncStatusSchema.parse(status);
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: { PK: SYSTEM_PK, SK: SYNC_SK, ...valid },
        }),
      );
    },
  };
}
