import {
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
} from "@llm-usage-lens/shared";
import { beforeEach, describe, expect, it } from "vitest";

import { getDailyRollups } from "@/lib/data/daily-rollups";
import { getSyncStatus } from "@/lib/data/sync-status";
import {
  TEST_TABLE_NAME,
  clearTable,
  loadFixtures,
  makeAccount,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

import { buildLocalDataSet } from "../scripts/run-local";
import { fixedClock, spyLogger } from "../test/support/in-memory-ports";
import { runCollector } from "./handler";
import { createAccountRegistry } from "./sinks/account-registry";
import { createRollupWriter } from "./sinks/rollup-writer";

// T-CL20 - System Architecture - Collector code layout (the handler wires the
// ports; src/sinks writes ACCT#* rollups and the SYSTEM sync status; scripts/
// run-local.ts is a local run into DynamoDB Local) and Lambda Collector Flow
// steps 6 and 7; Data Model - Entity: DailyRollup / SyncStatus. What the
// collector writes is what the dashboard's own read functions parse
// (Rule 60.17, 60.22).
// Inside the 12:00 UTC hour: the daily cost run (System Architecture - Cost
// Explorer once a day, CE1, 2026-12-14).
const NOW = new Date("2026-12-01T12:30:00.000Z");
const YESTERDAY = "2026-11-30";
const TODAY = "2026-12-01";

beforeEach(async () => {
  await clearTable();
});

describe("collector handler into DynamoDB Local, read back by the dashboard (T-CL20)", () => {
  it("writes rollups and a sync status that the dashboard's read functions parse", async () => {
    const accounts = [makeAccount(1), makeAccount(2)];
    await loadFixtures({ accounts });
    // CL6-D1: the registry read needs the PERF-1b marker.
    await putRaw({ PK: SYSTEM_PK, SK: MIGRATION_ACCOUNT_REGISTRY_SK });
    const dataSet = buildLocalDataSet({ accounts, now: NOW });
    const client = testDoc();

    const result = await runCollector({
      registry: createAccountRegistry({ client, tableName: TEST_TABLE_NAME }),
      costs: dataSet.costs,
      cloudWatch: dataSet.cloudWatch,
      cloudTrail: dataSet.cloudTrail,
      hourly: dataSet.hourly,
      prices: dataSet.prices,
      sink: createRollupWriter({
        client,
        tableName: TEST_TABLE_NAME,
        sleep: async () => undefined,
      }),
      clock: fixedClock(NOW.toISOString()),
      logger: spyLogger(),
      retentionDays: 365,
    });
    expect(result.syncStatus.status).toBe("success");

    for (const account of accounts) {
      const rollups = await getDailyRollups(
        account.accountId,
        YESTERDAY,
        TODAY,
      );
      expect(rollups.map((r) => r.date)).toEqual([YESTERDAY, TODAY]);
      const [yesterday, today] = rollups;
      expect(yesterday).toMatchObject({
        accountId: account.accountId,
        teamId: account.teamId,
        costFinalized: true,
      });
      expect(yesterday?.cost).toBeGreaterThan(0);
      expect(today?.costFinalized).toBe(false);
      expect(today?.cost).toBeGreaterThan(0);
      for (const model of Object.values(today?.models ?? {})) {
        expect(model).not.toHaveProperty("priceMissing");
      }
    }

    const sync = await getSyncStatus();
    expect(sync).toMatchObject({
      state: "synced",
      status: {
        status: "success",
        accountsTotal: 2,
        accountsSuccess: 2,
        accountsFailed: 0,
        nextScheduledAt: "2026-12-01T13:00:00.000Z",
      },
    });
  });
});
