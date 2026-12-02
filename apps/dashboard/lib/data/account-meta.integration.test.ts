import { DeleteCommand } from "@aws-sdk/lib-dynamodb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { backfillAccountRegistry } from "../../../../scripts/backfill-account-registry";
import { getDocumentClient } from "@/lib/dynamodb";
import {
  getAccountMeta,
  getAccountsByDepartment,
  getAllAccounts,
} from "@/lib/data/account-meta";

import {
  clearTable,
  ensureTestTable,
  loadFixtures,
  makeAccount,
  makeRollup,
  putRaw,
  testDoc,
  TEST_TABLE_NAME,
} from "@/test/support/test-support";

// Source: docs/specs/2026-05-15-data-model.md — "Entity: AccountMeta" access
// patterns; Rule 20.6 (paginate), Rule 60.17 (no silent failures).
const eng1 = makeAccount(1);
const eng2 = makeAccount(2, { accountName: "account-2" });
const fin = makeAccount(3, {
  departmentId: "dept-finance",
  departmentName: "Finance",
  teamId: "team-ledger",
  teamName: "Ledger",
});

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  await loadFixtures({ accounts: [eng1, eng2, fin] });
});

const byId = (a: { accountId: string }, b: { accountId: string }) =>
  a.accountId.localeCompare(b.accountId);

describe("getAccountMeta", () => {
  it("returns the parsed account without key attributes", async () => {
    const result = await getAccountMeta(eng1.accountId);
    expect(result).toEqual(eng1);
    expect(result).not.toHaveProperty("PK");
    expect(result).not.toHaveProperty("gsi1pk");
  });

  it("returns null for an unknown account", async () => {
    expect(await getAccountMeta("999999999999")).toBeNull();
  });

  it("rejects when the stored item fails the schema (no silent swallowing)", async () => {
    await putRaw({
      PK: "ACCT#000000000000",
      SK: "META",
      accountId: "000000000000",
      accountName: "",
    });
    await expect(getAccountMeta("000000000000")).rejects.toThrow();
  });
});

describe("getAllAccounts", () => {
  it("returns every AccountMeta and ignores other entities", async () => {
    await loadFixtures({ rollups: [makeRollup(eng1, "2026-10-20")] });
    const result = await getAllAccounts();
    expect([...result].sort(byId)).toEqual([eng1, eng2, fin]);
  });

  it("ignores identity items that share SK = META (regression: /api/accounts 500)", async () => {
    await putRaw({ PK: "IDENT#x", SK: "META" });
    await putRaw({
      PK: "IDENT#local:dev@localhost",
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: "IDENT#local:dev@localhost",
      oid: "local:dev@localhost",
      tid: "local",
      email: "dev@localhost",
      lastSignInAt: "2026-11-10T10:00:00.000Z",
      lastSeenRoles: ["internal-admin"],
      authMethod: "local",
      version: 1,
    });
    await putRaw({
      PK: "IDENT#master:master-admin",
      SK: "META",
      failedAttempts: 2,
    });
    const result = await getAllAccounts();
    expect([...result].sort(byId)).toEqual([eng1, eng2, fin]);
  });

  it("returns an empty array when there are no accounts", async () => {
    await clearTable();
    expect(await getAllAccounts()).toEqual([]);
  });

  it("paginates the scan past the 1MB page limit", async () => {
    // Bulky rollups push the scan past 1MB before all META items are read, so
    // a single Scan page cannot contain every account (Rule 20.6).
    const rollups = Array.from({ length: 35 }, (_, i) =>
      makeRollup(makeAccount(100 + i), "2026-10-20", { userCount: 450 }),
    );
    await loadFixtures({ rollups });
    const result = await getAllAccounts();
    expect([...result].sort(byId)).toEqual([eng1, eng2, fin]);
  });
});

describe("getAccountsByDepartment", () => {
  it("returns only accounts in that department", async () => {
    const result = await getAccountsByDepartment("dept-engineering");
    expect([...result].sort(byId)).toEqual([eng1, eng2]);

    expect(await getAccountsByDepartment("dept-finance")).toEqual([fin]);
  });

  it("returns [] for an unknown department", async () => {
    expect(await getAccountsByDepartment("dept-nope")).toEqual([]);
  });

  it("does not return rollups that share the table", async () => {
    await loadFixtures({ rollups: [makeRollup(eng1, "2026-10-20")] });
    const result = await getAccountsByDepartment("dept-engineering");
    expect(result).toHaveLength(2);
  });
});

// Source: docs/specs/2026-05-15-data-model.md - Access Patterns, item 2
// "PERF-1b" (account registry index), PB-D1, PB-D5; tests T-P1B2, T-P1B3, T-P1B5.
const MARKER = { PK: "SYSTEM", SK: "MIGRATION#ACCOUNT_REGISTRY" };

function recordCommands() {
  const names: string[] = [];
  const client = getDocumentClient();
  const original = client.send.bind(client) as (c: unknown) => Promise<unknown>;
  const spy = vi.spyOn(client, "send").mockImplementation(((
    command: unknown,
  ) => {
    names.push((command as { constructor: { name: string } }).constructor.name);
    return original(command);
  }) as never);
  return {
    count: (name: string) => names.filter((n) => n === name).length,
    restore: () => spy.mockRestore(),
  };
}

const newKeys = (a: { accountId: string; departmentId: string }) => ({
  gsi1pk: "ACCOUNTS",
  gsi1sk: `DEPT#${a.departmentId}#ACCT#${a.accountId}`,
});
const oldKeys = (a: { accountId: string; departmentId: string }) => ({
  gsi1pk: `DEPT#${a.departmentId}`,
  gsi1sk: `ACCT#${a.accountId}`,
});
const rawAccount = (
  a: ReturnType<typeof makeAccount>,
  keys: { gsi1pk: string; gsi1sk: string },
  extra: Record<string, unknown> = {},
) => ({
  ...a,
  PK: `ACCT#${a.accountId}`,
  SK: "META",
  ...keys,
  ...extra,
});

async function clearMarker(): Promise<void> {
  await testDoc().send(
    new DeleteCommand({ TableName: TEST_TABLE_NAME, Key: MARKER }),
  );
}

describe("account registry index (PERF-1b)", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("with the migration marker", () => {
    beforeEach(async () => {
      await putRaw(MARKER);
    });

    it("T-P1B2: getAllAccounts is Query on GSI1 gsi1pk = ACCOUNTS with zero Scans", async () => {
      const rec = recordCommands();
      const result = await getAllAccounts();
      rec.restore();
      expect([...result].sort(byId)).toEqual([eng1, eng2, fin]);
      expect(rec.count("ScanCommand")).toBe(0);
      expect(rec.count("QueryCommand")).toBeGreaterThanOrEqual(1);
    });

    it("T-P1B2 (Rule 20.6): getAllAccounts paginates the ACCOUNTS partition past 1MB", async () => {
      for (let i = 0; i < 8; i += 1) {
        const a = makeAccount(200 + i);
        await putRaw(rawAccount(a, newKeys(a), { pad: "x".repeat(150_000) }));
      }
      const rec = recordCommands();
      const result = await getAllAccounts();
      rec.restore();
      expect(result).toHaveLength(3 + 8);
      expect(rec.count("ScanCommand")).toBe(0);
      expect(rec.count("QueryCommand")).toBeGreaterThanOrEqual(2);
      expect(result[0]).not.toHaveProperty("gsi1pk");
    });

    it("T-P1B2: getAllAccounts lists a deactivated account and ignores other entities", async () => {
      const off = makeAccount(7, { active: false });
      await loadFixtures({
        accounts: [off],
        rollups: [makeRollup(eng1, "2026-10-20")],
      });
      await putRaw({ PK: "IDENT#x", SK: "META", gsi1pk: "IDENTS" });
      const result = await getAllAccounts();
      expect([...result].sort(byId)).toEqual([eng1, eng2, fin, off]);
    });

    it("T-P1B2: getAccountsByDepartment is a begins_with Query on ACCOUNTS, no Scan", async () => {
      const rec = recordCommands();
      const result = await getAccountsByDepartment("dept-engineering");
      rec.restore();
      expect([...result].sort(byId)).toEqual([eng1, eng2]);
      expect(rec.count("ScanCommand")).toBe(0);
      expect(rec.count("QueryCommand")).toBeGreaterThanOrEqual(1);
      expect(await getAccountsByDepartment("dept-nope")).toEqual([]);
    });

    it("T-P1B2: a department whose id is a prefix of another is not mixed in (dept-a vs dept-ab)", async () => {
      const a = makeAccount(31, {
        departmentId: "dept-a",
        departmentName: "A",
      });
      const ab = makeAccount(32, {
        departmentId: "dept-ab",
        departmentName: "AB",
      });
      await loadFixtures({ accounts: [a, ab] });
      expect(await getAccountsByDepartment("dept-a")).toEqual([a]);
      expect(await getAccountsByDepartment("dept-ab")).toEqual([ab]);
    });

    it("T-P1B2: a department id containing # is exact (a vs a#b share the DEPT#a# prefix)", async () => {
      const a = makeAccount(33, { departmentId: "a", departmentName: "A" });
      const ab = makeAccount(34, { departmentId: "a#b", departmentName: "AB" });
      await loadFixtures({ accounts: [a, ab] });
      expect(await getAccountsByDepartment("a")).toEqual([a]);
      expect(await getAccountsByDepartment("a#b")).toEqual([ab]);
    });

    it("T-P1B2 PB-D5: the marker is read per call (removing it switches back to Scan)", async () => {
      const first = recordCommands();
      await getAllAccounts();
      first.restore();
      expect(first.count("ScanCommand")).toBe(0);

      await clearMarker();
      const second = recordCommands();
      await getAllAccounts();
      second.restore();
      expect(second.count("ScanCommand")).toBeGreaterThanOrEqual(1);
    });
  });

  describe("without the migration marker", () => {
    it("T-P1B3: getAllAccounts is the Scan and lists an old-key account", async () => {
      const old = makeAccount(50, {
        departmentId: "dept-old",
        departmentName: "Old",
      });
      await putRaw(rawAccount(old, oldKeys(old)));
      const rec = recordCommands();
      const result = await getAllAccounts();
      rec.restore();
      expect(rec.count("ScanCommand")).toBeGreaterThanOrEqual(1);
      expect([...result].sort(byId)).toEqual([eng1, eng2, fin, old]);
    });

    it("T-P1B3: getAccountsByDepartment filters the Scan in memory and lists an old-key account", async () => {
      const old = makeAccount(51, {
        departmentId: "dept-engineering",
        departmentName: "Engineering",
      });
      await putRaw(rawAccount(old, oldKeys(old)));
      const rec = recordCommands();
      const result = await getAccountsByDepartment("dept-engineering");
      rec.restore();
      expect(rec.count("ScanCommand")).toBeGreaterThanOrEqual(1);
      expect([...result].sort(byId)).toEqual([eng1, eng2, old]);
      expect(await getAccountsByDepartment("dept-nope")).toEqual([]);
    });

    it("T-P1B3: the in-memory department filter is exact (dept-a does not return dept-ab)", async () => {
      const a = makeAccount(61, { departmentId: "dept-a" });
      const ab = makeAccount(62, { departmentId: "dept-ab" });
      await putRaw(rawAccount(a, oldKeys(a)));
      await putRaw(rawAccount(ab, oldKeys(ab)));
      expect(await getAccountsByDepartment("dept-a")).toEqual([a]);
    });
  });

  it("T-P1B5: an old-key account is listed exactly once before and after the backfill", async () => {
    const old = makeAccount(70, {
      departmentId: "dept-old",
      departmentName: "Old",
    });
    const off = makeAccount(71, { active: false, departmentId: "dept-old" });
    await putRaw(rawAccount(old, oldKeys(old)));
    await putRaw(rawAccount(off, oldKeys(off)));
    const count = (list: { accountId: string }[], id: string) =>
      list.filter((a) => a.accountId === id).length;

    const before = await getAllAccounts();
    expect(count(before, old.accountId)).toBe(1);
    expect(count(before, off.accountId)).toBe(1);

    await backfillAccountRegistry(testDoc(), TEST_TABLE_NAME);

    const rec = recordCommands();
    const after = await getAllAccounts();
    rec.restore();
    expect(rec.count("ScanCommand")).toBe(0);
    expect(after).toHaveLength(before.length);
    expect(count(after, old.accountId)).toBe(1);
    expect(count(after, off.accountId)).toBe(1);
    expect(
      (await getAccountsByDepartment("dept-old"))
        .map((a) => a.accountId)
        .sort(),
    ).toEqual([old.accountId, off.accountId]);
  });
});
