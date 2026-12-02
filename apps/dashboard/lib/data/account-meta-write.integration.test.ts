import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { CreateAccountInput } from "@llm-usage-lens/shared";

import {
  createAccount,
  deactivateAccount,
  getAccountMeta,
  getAccountsByDepartment,
  updateAccount,
} from "@/lib/data/account-meta";

import {
  clearTable,
  ensureTestTable,
  loadFixtures,
  makeAccount,
  testDoc,
  TEST_TABLE_NAME,
} from "@/test/support/test-support";

const acct = (n: number) => String(n).padStart(12, "0");

// Source: docs/specs/2026-05-15-data-model.md — "Entity: AccountMeta"
// (GSI1 keyed by department), "API Routes" (Settings CRUD), Rule 60.17.
const NOW = new Date("2026-10-29T10:00:00.000Z");
const existing = makeAccount(1);
const input: CreateAccountInput = {
  accountId: acct(42),
  accountName: "new-account",
  departmentId: "dept-finance",
  departmentName: "Finance",
  teamId: "team-ledger",
  teamName: "Ledger",
  region: "ap-southeast-2",
};

beforeAll(ensureTestTable);
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await clearTable();
  await loadFixtures({ accounts: [existing] });
});
afterEach(() => vi.useRealTimers());

describe("createAccount", () => {
  it("stores an active account with createdAt/updatedAt and indexes it by department", async () => {
    const created = await createAccount(input);
    expect(created).toEqual({
      ...input,
      active: true,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    expect(await getAccountMeta(input.accountId)).toEqual(created);
    const byDept = await getAccountsByDepartment("dept-finance");
    expect(byDept.map((a) => a.accountId)).toEqual([input.accountId]);
  });

  it("rejects when the account already exists and leaves it unchanged", async () => {
    await expect(
      createAccount({ ...input, accountId: existing.accountId }),
    ).rejects.toThrow();
    expect(await getAccountMeta(existing.accountId)).toEqual(existing);
  });
});

describe("updateAccount", () => {
  it("applies a partial patch, bumps updatedAt, keeps createdAt", async () => {
    const updated = await updateAccount(existing.accountId, {
      accountName: "renamed",
    });
    expect(updated).toEqual({
      ...existing,
      accountName: "renamed",
      updatedAt: NOW.toISOString(),
    });
    expect(await getAccountMeta(existing.accountId)).toEqual(updated);
  });

  it("moves the account in the department index when departmentId changes", async () => {
    await updateAccount(existing.accountId, {
      departmentId: "dept-finance",
      departmentName: "Finance",
    });
    expect(await getAccountsByDepartment("dept-engineering")).toEqual([]);
    const moved = await getAccountsByDepartment("dept-finance");
    expect(moved.map((a) => a.accountId)).toEqual([existing.accountId]);
  });

  it("returns null and creates nothing for a missing account", async () => {
    expect(
      await updateAccount("999999999999", { accountName: "x" }),
    ).toBeNull();
    expect(await getAccountMeta("999999999999")).toBeNull();
  });
});

// Source: docs/specs/2026-05-15-data-model.md - Access Patterns, item 2
// "PERF-1b", PB-D1, PB-D4; test T-P1B1.
async function storedKeys(accountId: string) {
  const { Item } = await testDoc().send(
    new GetCommand({
      TableName: TEST_TABLE_NAME,
      Key: { PK: `ACCT#${accountId}`, SK: "META" },
    }),
  );
  return { gsi1pk: Item?.gsi1pk, gsi1sk: Item?.gsi1sk };
}

describe("account registry keys (PERF-1b)", () => {
  it("T-P1B1 PB-D4: createAccount writes gsi1pk ACCOUNTS and gsi1sk DEPT#{dept}#ACCT#{id}", async () => {
    const created = await createAccount(input);
    expect(await storedKeys(input.accountId)).toEqual({
      gsi1pk: "ACCOUNTS",
      gsi1sk: `DEPT#dept-finance#ACCT#${input.accountId}`,
    });
    expect(created).not.toHaveProperty("gsi1pk");
    expect(created).not.toHaveProperty("PK");
  });

  it("T-P1B1 PB-D4: a seeded account carries the registry keys (writeSeed, PB-D3)", async () => {
    expect(await storedKeys(existing.accountId)).toEqual({
      gsi1pk: "ACCOUNTS",
      gsi1sk: `DEPT#dept-engineering#ACCT#${existing.accountId}`,
    });
  });

  it("T-P1B1 PB-D4: a department change moves both keys in the same write", async () => {
    const updated = await updateAccount(existing.accountId, {
      departmentId: "dept-finance",
      departmentName: "Finance",
    });
    expect(updated).not.toHaveProperty("gsi1sk");
    expect(await storedKeys(existing.accountId)).toEqual({
      gsi1pk: "ACCOUNTS",
      gsi1sk: `DEPT#dept-finance#ACCT#${existing.accountId}`,
    });
  });

  it("T-P1B1 PB-D4: an update without a department change leaves the keys as they are", async () => {
    const before = await storedKeys(existing.accountId);
    await updateAccount(existing.accountId, { accountName: "renamed" });
    await deactivateAccount(existing.accountId);
    expect(await storedKeys(existing.accountId)).toEqual(before);
    expect(before.gsi1pk).toBe("ACCOUNTS");
  });
});

describe("deactivateAccount", () => {
  it("soft-deletes: active false, item retained", async () => {
    const result = await deactivateAccount(existing.accountId);
    expect(result).toMatchObject({
      accountId: existing.accountId,
      active: false,
    });
    expect(await getAccountMeta(existing.accountId)).toMatchObject({
      active: false,
      accountName: existing.accountName,
    });
  });

  it("returns null for a missing account", async () => {
    expect(await deactivateAccount("999999999999")).toBeNull();
  });
});
