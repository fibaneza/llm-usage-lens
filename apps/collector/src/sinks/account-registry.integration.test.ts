import { beforeEach, describe, expect, it } from "vitest";

import {
  TEST_TABLE_NAME,
  clearTable,
  loadFixtures,
  makeAccount,
  makeRollup,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

import { createAccountRegistry } from "./account-registry";

// System Architecture - Lambda Collector Flow step 1 (all AccountMeta items
// with active: true; only registered accounts receive rollups); Data Model -
// Entity: AccountMeta, Access Patterns (every read of the account list loops
// on LastEvaluatedKey, Rule 20.6); Collector code layout (src/sinks: the
// account-registry reader). Runs against DynamoDB Local (Rule 60.22).
beforeEach(async () => {
  await clearTable();
});

describe("createAccountRegistry.activeAccounts (Lambda Collector Flow step 1)", () => {
  it("returns an empty list for an empty table", async () => {
    const registry = createAccountRegistry({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
    });
    expect(await registry.activeAccounts()).toEqual([]);
  });

  it("returns every active account and no deactivated one, parsed as AccountMeta", async () => {
    const active = [1, 2, 3].map((n) => makeAccount(n));
    const inactive = makeAccount(9, { active: false });
    await loadFixtures({ accounts: [...active, inactive] });

    const registry = createAccountRegistry({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
    });
    const result = await registry.activeAccounts();
    expect(result.map((a) => a.accountId).sort()).toEqual(
      active.map((a) => a.accountId),
    );
    expect(result.find((a) => a.accountId === "000000000001")).toEqual(
      active[0],
    );
  });

  it("follows LastEvaluatedKey across pages, ignoring other items that share SK = META or live beside the accounts (Rule 20.6)", async () => {
    const accounts = Array.from({ length: 7 }, (_, i) => makeAccount(i + 1));
    await loadFixtures({
      accounts,
      rollups: accounts.map((a) => ({
        ...makeRollup(a, "2026-11-30"),
      })),
    });
    // Another entity with SK = META (Data Model - Access Patterns note).
    await putRaw({
      PK: "IDENT#00000000-0000-4000-8000-000000000001",
      SK: "META",
      email: "someone@example.com",
    });

    const seen: number[] = [];
    const counting = {
      send: (command: unknown) => {
        seen.push(1);
        return testDoc().send(command as never);
      },
    } as unknown as ReturnType<typeof testDoc>;
    const registry = createAccountRegistry({
      client: counting,
      tableName: TEST_TABLE_NAME,
      pageSize: 2,
    });
    const result = await registry.activeAccounts();

    expect(result.map((a) => a.accountId).sort()).toEqual(
      accounts.map((a) => a.accountId),
    );
    expect(seen.length).toBeGreaterThan(1);
  });
});
