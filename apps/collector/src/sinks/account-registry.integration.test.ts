import {
  ACCOUNTS_GSI1PK,
  GSI1_NAME,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
} from "@llm-usage-lens/shared";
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

import {
  AccountRegistryNotMigratedError,
  createAccountRegistry,
} from "./account-registry";

const putMarker = () =>
  putRaw({ PK: SYSTEM_PK, SK: MIGRATION_ACCOUNT_REGISTRY_SK });

function recordingClient() {
  const commands: { name: string; input: Record<string, unknown> }[] = [];
  const client = {
    send: (command: { constructor: { name: string }; input: never }) => {
      commands.push({
        name: command.constructor.name,
        input: command.input as Record<string, unknown>,
      });
      return testDoc().send(command as never);
    },
  } as unknown as ReturnType<typeof testDoc>;
  return { client, commands };
}

// System Architecture - Lambda Collector Flow step 1 (all AccountMeta items
// with active: true; only registered accounts receive rollups); Data Model -
// Entity: AccountMeta, Access Patterns (every read of the account list loops
// on LastEvaluatedKey, Rule 20.6); Collector code layout (src/sinks: the
// account-registry reader). Runs against DynamoDB Local (Rule 60.22).
// Unit CL6 (System Architecture - The registry read, T-CL31, T-CL32, CL6-D1 to
// CL6-D5; Data Model - PERF-1b).
beforeEach(async () => {
  await clearTable();
});

describe("createAccountRegistry.activeAccounts (Lambda Collector Flow step 1)", () => {
  it("returns an empty list for an empty table once migrated (T-CL31)", async () => {
    await putMarker();
    const registry = createAccountRegistry({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
    });
    expect(await registry.activeAccounts()).toEqual([]);
  });

  it("returns every active account and no deactivated one, parsed as AccountMeta (T-CL31, CL6-D5)", async () => {
    await putMarker();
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

  it("pages on LastEvaluatedKey and ignores other items beside the accounts (T-CL31, Rule 20.6)", async () => {
    await putMarker();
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

    const { client: counting, commands } = recordingClient();
    const registry = createAccountRegistry({
      client: counting,
      tableName: TEST_TABLE_NAME,
      pageSize: 2,
    });
    const result = await registry.activeAccounts();

    expect(result.map((a) => a.accountId).sort()).toEqual(
      accounts.map((a) => a.accountId),
    );
    const queries = commands.filter((c) => c.name === "QueryCommand");
    expect(queries.length).toBeGreaterThan(1);
  });

  it("reads the marker with one GetItem, then Query on GSI1 for ACCOUNTS, never a Scan (T-CL31, CL6-D1)", async () => {
    await putMarker();
    await loadFixtures({ accounts: [makeAccount(1), makeAccount(2)] });
    const { client, commands } = recordingClient();
    await createAccountRegistry({
      client,
      tableName: TEST_TABLE_NAME,
    }).activeAccounts();

    expect(commands.map((c) => c.name)[0]).toBe("GetCommand");
    expect(commands[0]?.input.Key).toEqual({
      PK: SYSTEM_PK,
      SK: MIGRATION_ACCOUNT_REGISTRY_SK,
    });
    expect(commands.filter((c) => c.name === "GetCommand")).toHaveLength(1);
    expect(commands.some((c) => c.name === "ScanCommand")).toBe(false);
    const queries = commands.filter((c) => c.name === "QueryCommand");
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.input.IndexName).toBe(GSI1_NAME);
      expect(JSON.stringify(q.input)).toContain(ACCOUNTS_GSI1PK);
      expect(JSON.stringify(q.input)).toContain("gsi1pk");
    }
  });

  it("does not list an AccountMeta item without the GSI1 keys: the backfill is required (T-CL31, CL6-D4)", async () => {
    await putMarker();
    const bare = makeAccount(5);
    await putRaw({ PK: `ACCT#${bare.accountId}`, SK: "META", ...bare });
    const registry = createAccountRegistry({
      client: testDoc(),
      tableName: TEST_TABLE_NAME,
    });
    expect(await registry.activeAccounts()).toEqual([]);
  });

  it("without the migration marker rejects with AccountRegistryNotMigratedError and sends no Query or Scan (T-CL32, CL6-D3)", async () => {
    await loadFixtures({ accounts: [makeAccount(1)] });
    const { client, commands } = recordingClient();
    const registry = createAccountRegistry({
      client,
      tableName: TEST_TABLE_NAME,
    });
    const failure = await registry.activeAccounts().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AccountRegistryNotMigratedError);
    expect(failure).toMatchObject({ name: "AccountRegistryNotMigratedError" });
    expect(
      commands.filter((c) => /^(Query|Scan)Command$/.test(c.name)),
    ).toHaveLength(0);
  });
});
