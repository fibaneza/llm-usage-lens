import { BatchWriteCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  DailyRollupItemSchema,
  SYNC_SK,
  SYSTEM_PK,
  accountPk,
  dailySk,
  datePk,
} from "@llm-usage-lens/shared";
import type { DailyRollupItem, SyncStatus } from "@llm-usage-lens/shared";
import { beforeEach, describe, expect, it } from "vitest";

import {
  TEST_TABLE_NAME,
  clearTable,
  makeAccount,
  makeRollup,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

import { createRollupWriter } from "./rollup-writer";

// System Architecture - Lambda Collector Flow step 6 (BatchWriteItem, 25 items
// a batch, DailyRollupItemSchema before writing), step 7 (SyncStatus) and
// Collector code layout - Writes ("unprocessed items are sent again a bounded
// number of times with a growing wait"; src/sinks writes only ACCT#* rollups
// and the SYSTEM sync status, T-CL17); Platform - Data isolation; Data Model -
// Entity: SyncStatus. Runs against DynamoDB Local (Rule 60.22).
const DATE = "2026-11-30";

function rollup(n: number, date = DATE): DailyRollupItem {
  const account = makeAccount(n);
  return DailyRollupItemSchema.parse({
    ...makeRollup(account, date),
    PK: accountPk(account.accountId),
    SK: dailySk(date),
    gsi1pk: datePk(date),
    gsi1sk: accountPk(account.accountId),
  });
}

const status = (overrides: Partial<SyncStatus> = {}): SyncStatus => ({
  lastRunAt: "2026-12-01T09:30:00.000Z",
  nextScheduledAt: "2026-12-01T10:00:00.000Z",
  status: "success",
  accountsTotal: 2,
  accountsSuccess: 2,
  accountsFailed: 0,
  errors: [],
  durationMs: 1200,
  ...overrides,
});

async function stored(pk: string, sk: string) {
  const { Item } = await testDoc().send(
    new GetCommand({ TableName: TEST_TABLE_NAME, Key: { PK: pk, SK: sk } }),
  );
  return Item;
}

// A client wrapper over the real DynamoDB Local client: records the size of
// every BatchWriteItem and lets a test hold back requests as UnprocessedItems.
function wrapClient(
  holdBack: (attempt: number, requests: unknown[]) => unknown[],
) {
  const real = testDoc();
  const sent: number[] = [];
  let attempt = 0;
  const client = {
    async send(command: {
      input?: { RequestItems?: Record<string, unknown[]> };
    }) {
      const requests = command.input?.RequestItems?.[TEST_TABLE_NAME];
      if (!requests) return real.send(command as never);
      attempt += 1;
      sent.push(requests.length);
      const held = holdBack(attempt, requests);
      const forward = requests.filter((r) => !held.includes(r));
      if (forward.length > 0) {
        await real.send(
          new BatchWriteCommand({
            RequestItems: { [TEST_TABLE_NAME]: forward as never },
          }),
        );
      }
      return {
        UnprocessedItems: held.length > 0 ? { [TEST_TABLE_NAME]: held } : {},
      };
    },
  } as unknown as DynamoDBDocumentClient;
  return { client, sent };
}

beforeEach(async () => {
  await clearTable();
});

describe("createRollupWriter.writeRollups - batches and validation (Lambda Collector Flow step 6, T-CL17)", () => {
  it("writes the items with the keys they carry, in batches of at most 25", async () => {
    const items = Array.from({ length: 60 }, (_, i) => rollup(i + 1));
    const { client, sent } = wrapClient(() => []);
    const writer = createRollupWriter({
      client,
      tableName: TEST_TABLE_NAME,
      sleep: async () => undefined,
    });
    await writer.writeRollups(items);

    expect(sent).toEqual([25, 25, 10]);
    const first = items[0] as DailyRollupItem;
    expect(await stored(first.PK, first.SK)).toMatchObject({
      date: DATE,
      gsi1pk: `DATE#${DATE}`,
      expiresAt: first.expiresAt,
    });
    const last = items[59] as DailyRollupItem;
    expect(await stored(last.PK, last.SK)).toBeDefined();
  });

  it("validates every item with DailyRollupItemSchema before sending anything", async () => {
    const good = rollup(1);
    const broken = { ...rollup(2), cost: 999 }; // breaks the cost invariant
    const { client, sent } = wrapClient(() => []);
    const writer = createRollupWriter({
      client,
      tableName: TEST_TABLE_NAME,
      sleep: async () => undefined,
    });
    await expect(writer.writeRollups([good, broken])).rejects.toThrow();

    expect(sent).toEqual([]);
    expect(await stored(good.PK, good.SK)).toBeUndefined();
  });

  // Security matrix: T-CL17, Platform - Data isolation (the collector writes
  // only ACCT#* rollups and the SYSTEM sync status).
  it.each([
    ["an identity key", "IDENT#00000000-0000-4000-8000-000000000001"],
    ["the SYSTEM partition", "SYSTEM"],
    ["an audit key", "AUDIT#2026-11-30"],
    ["a LiteLLM key", "LITELLM#CONFIG"],
  ])(
    "refuses an item whose PK is %s, and writes nothing from the call",
    async (_label, pk) => {
      const good = rollup(1);
      const foreign = { ...rollup(2), PK: pk };
      const { client, sent } = wrapClient(() => []);
      const writer = createRollupWriter({
        client,
        tableName: TEST_TABLE_NAME,
        sleep: async () => undefined,
      });
      await expect(writer.writeRollups([good, foreign])).rejects.toThrow();

      expect(sent).toEqual([]);
      expect(await stored(good.PK, good.SK)).toBeUndefined();
      expect(await stored(pk, foreign.SK)).toBeUndefined();
    },
  );
});

describe("createRollupWriter.writeRollups - unprocessed items (Collector code layout - Writes, T-CL17)", () => {
  it("sends only the unprocessed items again, after a wait, until all are stored", async () => {
    const items = Array.from({ length: 5 }, (_, i) => rollup(i + 1));
    const sleeps: number[] = [];
    const { client, sent } = wrapClient((attempt, requests) =>
      attempt === 1 ? requests.slice(3) : [],
    );
    const writer = createRollupWriter({
      client,
      tableName: TEST_TABLE_NAME,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await writer.writeRollups(items);

    expect(sent).toEqual([5, 2]);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(0);
    for (const item of items) {
      expect(await stored(item.PK, item.SK)).toBeDefined();
    }
  });

  it("waits longer before each further attempt, and after the bound rejects instead of looping", async () => {
    const sleeps: number[] = [];
    const { client, sent } = wrapClient((_attempt, requests) => requests);
    const writer = createRollupWriter({
      client,
      tableName: TEST_TABLE_NAME,
      maxAttempts: 4,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(writer.writeRollups([rollup(1)])).rejects.toThrow();

    expect(sent).toHaveLength(4);
    expect(sleeps).toHaveLength(3);
    expect(sleeps[0]).toBeGreaterThan(0);
    expect(sleeps[1]).toBeGreaterThan(sleeps[0] as number);
    expect(sleeps[2]).toBeGreaterThan(sleeps[1] as number);
  });
});

describe("createRollupWriter.writeSyncStatus (Data Model - Entity: SyncStatus, T-CL17)", () => {
  it("writes the one SYSTEM / SYNC#LATEST item with the status fields, and overwrites it on the next run", async () => {
    const writer = createRollupWriter({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
      sleep: async () => undefined,
    });
    await writer.writeSyncStatus(
      status({
        status: "partial",
        accountsSuccess: 1,
        accountsFailed: 1,
        errors: [{ accountId: "111122223333", message: "costs failed" }],
      }),
    );
    expect(await stored(SYSTEM_PK, SYNC_SK)).toMatchObject({
      status: "partial",
      errors: [{ accountId: "111122223333", message: "costs failed" }],
    });

    await writer.writeSyncStatus(status());
    const item = await stored(SYSTEM_PK, SYNC_SK);
    expect(item).toMatchObject({ status: "success", errors: [] });
    expect(item).toMatchObject({ nextScheduledAt: "2026-12-01T10:00:00.000Z" });
  });

  it("validates with SyncStatusSchema and writes nothing for an invalid status", async () => {
    const writer = createRollupWriter({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
      sleep: async () => undefined,
    });
    await expect(
      writer.writeSyncStatus({
        ...status(),
        status: "bogus",
      } as unknown as SyncStatus),
    ).rejects.toThrow();
    expect(await stored(SYSTEM_PK, SYNC_SK)).toBeUndefined();
  });

  it("never touches another item: a neighbouring SYSTEM item survives", async () => {
    await putRaw({
      PK: SYSTEM_PK,
      SK: "MIGRATION#ACCOUNT_REGISTRY",
      done: true,
    });
    const writer = createRollupWriter({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
      sleep: async () => undefined,
    });
    await writer.writeSyncStatus(status());
    expect(await stored(SYSTEM_PK, "MIGRATION#ACCOUNT_REGISTRY")).toEqual({
      PK: SYSTEM_PK,
      SK: "MIGRATION#ACCOUNT_REGISTRY",
      done: true,
    });
  });
});
