import { DeleteTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  backfillAccountRegistry,
  runBackfill,
} from "./backfill-account-registry";
import { createTable } from "./create-table";

// Source: docs/specs/2026-05-15-data-model.md - Access Patterns, item 2
// "PERF-1b", *Migration* (backfill script), PB-D6 (local-only, no flag);
// test T-P1B4; Rule 10.5 (scripts refuse non-local endpoints).
//
// API the implementation must provide (scripts/backfill-account-registry.ts):
//   export async function backfillAccountRegistry(
//     doc: DynamoDBDocumentClient, tableName: string,
//   ): Promise<{ moved: number; alreadyMoved: number }>;
//   export async function runBackfill(): Promise<{ moved: number; alreadyMoved: number }>;
//     (uses resolveTarget(); throws for a non-local DYNAMODB_ENDPOINT before
//      any client is built)
const raw = new DynamoDBClient({
  endpoint: process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000",
  region: process.env.AWS_REGION ?? "us-east-1",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
});
const doc = DynamoDBDocumentClient.from(raw, {
  marshallOptions: { removeUndefinedValues: true },
});
const tableName = `bedrock-usage-test-bf-${Math.random().toString(36).slice(2, 10)}`;
const MARKER_KEY = { PK: "SYSTEM", SK: "MIGRATION#ACCOUNT_REGISTRY" };

const account = (n: number, over: Record<string, unknown> = {}) => {
  const accountId = String(n).padStart(12, "0");
  const departmentId = (over.departmentId as string | undefined) ?? "dept-eng";
  return {
    PK: `ACCT#${accountId}`,
    SK: "META",
    gsi1pk: `DEPT#${departmentId}`,
    gsi1sk: `ACCT#${accountId}`,
    accountId,
    accountName: `account-${n}`,
    departmentId,
    departmentName: "Eng",
    teamId: "team-a",
    teamName: "A",
    region: "ap-southeast-2",
    active: true,
    createdAt: "2026-05-15T08:00:00.000Z",
    updatedAt: "2026-05-15T08:00:00.000Z",
    ...over,
  };
};

async function scanAll(): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await doc.send(
      new ScanCommand({ TableName: tableName, ExclusiveStartKey: startKey }),
    );
    items.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return items;
}

const byKey = (items: Record<string, unknown>[]) =>
  Object.fromEntries(items.map((i) => [`${i.PK}|${i.SK}`, i]));

async function seedOldTable(): Promise<void> {
  const others = [
    {
      PK: "IDENT#local:dev@localhost",
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: "IDENT#local:dev@localhost",
      oid: "local:dev@localhost",
    },
    {
      PK: "ACCT#000000000001",
      SK: "DAILY#2026-10-20",
      gsi1pk: "DATE#2026-10-20",
      gsi1sk: "ACCT#000000000001",
      cost: 1,
    },
    { PK: "SYSTEM", SK: "SYNC#LATEST", syncedAt: "2026-10-20T00:00:00.000Z" },
  ];
  const accounts = [
    account(1),
    account(2, { active: false }),
    account(3, { departmentId: "dept-fin" }),
  ];
  for (const Item of [...accounts, ...others]) {
    await doc.send(new PutCommand({ TableName: tableName, Item }));
  }
}

beforeAll(async () => {
  await createTable(raw, tableName);
});

afterAll(async () => {
  await raw.send(new DeleteTableCommand({ TableName: tableName }));
  raw.destroy();
});

describe("backfillAccountRegistry (T-P1B4)", () => {
  it("T-P1B4: moves every old account, active and deactivated, and changes nothing else on them", async () => {
    // createTable wrote the marker on the new table (PB-D2); remove it to
    // model an existing table that predates PERF-1b.
    await doc.send(
      new DeleteCommand({ TableName: tableName, Key: MARKER_KEY }),
    );
    expect(
      (
        await doc.send(
          new GetCommand({ TableName: tableName, Key: MARKER_KEY }),
        )
      ).Item,
    ).toBeUndefined();
    await seedOldTable();
    const before = byKey(await scanAll());

    const result = await backfillAccountRegistry(doc, tableName);
    expect(result).toEqual({ moved: 3, alreadyMoved: 0 });

    const after = byKey(await scanAll());
    for (const n of [1, 2, 3]) {
      const id = String(n).padStart(12, "0");
      const key = `ACCT#${id}|META`;
      const old = before[key];
      expect(after[key]).toEqual({
        ...old,
        gsi1pk: "ACCOUNTS",
        gsi1sk: `DEPT#${String(old?.departmentId)}#ACCT#${id}`,
      });
    }
    expect(after[`ACCT#000000000002|META`]?.active).toBe(false);
  });

  it("T-P1B4: leaves non-account items untouched (identity META, rollups, sync status)", async () => {
    const after = byKey(await scanAll());
    const before = {
      "IDENT#local:dev@localhost|META": {
        PK: "IDENT#local:dev@localhost",
        SK: "META",
        gsi1pk: "IDENTS",
        gsi1sk: "IDENT#local:dev@localhost",
        oid: "local:dev@localhost",
      },
      "ACCT#000000000001|DAILY#2026-10-20": {
        PK: "ACCT#000000000001",
        SK: "DAILY#2026-10-20",
        gsi1pk: "DATE#2026-10-20",
        gsi1sk: "ACCT#000000000001",
        cost: 1,
      },
      "SYSTEM|SYNC#LATEST": {
        PK: "SYSTEM",
        SK: "SYNC#LATEST",
        syncedAt: "2026-10-20T00:00:00.000Z",
      },
    };
    for (const [key, item] of Object.entries(before)) {
      expect(after[key]).toEqual(item);
    }
  });

  it("T-P1B4: writes the migration marker (PK SYSTEM, SK MIGRATION#ACCOUNT_REGISTRY)", async () => {
    const { Item } = await doc.send(
      new GetCommand({ TableName: tableName, Key: MARKER_KEY }),
    );
    expect(Item).toBeDefined();
    expect(Item).toMatchObject(MARKER_KEY);
    expect(Item).not.toHaveProperty("gsi1pk");
  });

  it("T-P1B4: a second run is idempotent: moved 0, no item changes, marker kept", async () => {
    const before = byKey(await scanAll());
    const result = await backfillAccountRegistry(doc, tableName);
    expect(result).toEqual({ moved: 0, alreadyMoved: 3 });
    expect(byKey(await scanAll())).toEqual(before);
  });

  it("T-P1B4: a mixed table moves only the old items", async () => {
    await doc.send(new PutCommand({ TableName: tableName, Item: account(4) }));
    const before = byKey(await scanAll());
    const result = await backfillAccountRegistry(doc, tableName);
    expect(result).toEqual({ moved: 1, alreadyMoved: 3 });
    const after = byKey(await scanAll());
    expect(after["ACCT#000000000004|META"]).toMatchObject({
      gsi1pk: "ACCOUNTS",
      gsi1sk: "DEPT#dept-eng#ACCT#000000000004",
      updatedAt: before["ACCT#000000000004|META"]?.updatedAt,
    });
    expect(after["ACCT#000000000001|META"]).toEqual(
      before["ACCT#000000000001|META"],
    );
  });
});

describe("backfillAccountRegistry rejects an invalid old account (T-P1B4, Rule 60.17)", () => {
  it("T-P1B4: an old account missing departmentId rejects, writes no 'undefined' key and no marker (no silent skip)", async () => {
    const badTable = `bedrock-usage-test-bf-bad-${Math.random().toString(36).slice(2, 10)}`;
    await createTable(raw, badTable);
    try {
      await doc.send(
        new DeleteCommand({ TableName: badTable, Key: MARKER_KEY }),
      );
      const { departmentId: _omit, ...bad } = account(7);
      void _omit;
      for (const Item of [account(5), bad]) {
        await doc.send(new PutCommand({ TableName: badTable, Item }));
      }
      await expect(backfillAccountRegistry(doc, badTable)).rejects.toThrow();

      const items: Record<string, unknown>[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await doc.send(
          new ScanCommand({ TableName: badTable, ExclusiveStartKey: startKey }),
        );
        items.push(...(page.Items ?? []));
        startKey = page.LastEvaluatedKey;
      } while (startKey);
      for (const i of items) {
        expect(String(i.gsi1sk)).not.toContain("undefined");
      }
      expect(items.find((i) => i.PK === "SYSTEM")).toBeUndefined();
    } finally {
      await raw.send(new DeleteTableCommand({ TableName: badTable }));
    }
  });
});

describe("runBackfill refuses a non-local endpoint (T-P1B4, Rule 10.5, PB-D6)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("T-P1B4: rejects with the refusal for a deployed endpoint and sends nothing", async () => {
    vi.stubEnv(
      "DYNAMODB_ENDPOINT",
      "https://dynamodb.ap-southeast-2.amazonaws.com",
    );
    const spy = vi.spyOn(DynamoDBClient.prototype, "send");
    try {
      await expect(runBackfill()).rejects.toThrow(/non-local/);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("T-P1B4: there is no non-local mode: the flag does not lift the refusal", async () => {
    vi.stubEnv("DYNAMODB_ENDPOINT", "https://dynamodb.us-east-1.amazonaws.com");
    const argv = process.argv;
    process.argv = [...argv, "--allow-non-local"];
    try {
      await expect(runBackfill()).rejects.toThrow(/non-local/);
    } finally {
      process.argv = argv;
    }
  });
});
