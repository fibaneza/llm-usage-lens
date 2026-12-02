import {
  DeleteTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
} from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTable } from "./create-table";
import { prepareE2eTable } from "./e2e-prepare-table";

// Testing guide - E2E table: ET-D2 (delete, create, default seed), ET-D3 (a
// fresh table), ET-D4 (guards); T-ET2, T-ET3. The real E2E name must never be
// used in a test, so prepareE2eTable takes the allowed name as `allowedTable`
// (default E2E_TABLE) and the guard compares to it; every table here is a
// made-up stand-in on DynamoDB Local, never bedrock-usage or bedrock-usage-e2e.
const endpoint = process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000";
const raw = new DynamoDBClient({
  endpoint,
  region: process.env.AWS_REGION ?? "us-east-1",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
});
const doc = DynamoDBDocumentClient.from(raw, {
  marshallOptions: { removeUndefinedValues: true },
});
const suffix = Math.random().toString(36).slice(2, 10);
const e2eStandIn = `bedrock-usage-et1-e2e-${suffix}`;
const devStandIn = `bedrock-usage-et1-dev-${suffix}`;
const MARKER = { PK: "MARKER", SK: "ET1" };
const CREATED_TEAM_PK = "APPTEAM#appteam-00000000-0000-4000-8000-000000000001";

const exists = async (name: string) => {
  try {
    await raw.send(new DescribeTableCommand({ TableName: name }));
    return true;
  } catch (error) {
    if (error instanceof ResourceNotFoundException) return false;
    throw error;
  }
};
const scanKeys = async (name: string) => {
  const items: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await doc.send(
      new ScanCommand({ TableName: name, ExclusiveStartKey: startKey }),
    );
    items.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return items;
};
const drop = async (name: string) => {
  try {
    await raw.send(new DeleteTableCommand({ TableName: name }));
  } catch (error) {
    if (!(error instanceof ResourceNotFoundException)) throw error;
  }
};

beforeAll(async () => {
  await createTable(raw, e2eStandIn);
  await createTable(raw, devStandIn);
  await doc.send(new PutCommand({ TableName: e2eStandIn, Item: MARKER }));
  await doc.send(new PutCommand({ TableName: devStandIn, Item: MARKER }));
});

afterAll(async () => {
  await drop(e2eStandIn);
  await drop(devStandIn);
  raw.destroy();
});

describe("prepareE2eTable on DynamoDB Local (T-ET2)", () => {
  it("replaces the table's content with the default seed and leaves another table alone (ET-D2, ET-D3, T-ET2)", async () => {
    await prepareE2eTable({
      endpoint,
      tableName: e2eStandIn,
      allowedTable: e2eStandIn,
      client: raw,
    });

    const marker = await doc.send(
      new GetCommand({ TableName: e2eStandIn, Key: MARKER }),
    );
    expect(marker.Item).toBeUndefined();
    const items = await scanKeys(e2eStandIn);
    expect(items.some((i) => String(i.SK).startsWith("DAILY#"))).toBe(true);
    const sync = await doc.send(
      new GetCommand({
        TableName: e2eStandIn,
        Key: { PK: "SYSTEM", SK: "SYNC#LATEST" },
      }),
    );
    expect(sync.Item).toBeDefined();
    // The default seed of `pnpm db:seed` includes the created team that the
    // e2e specs read (scripts/seed.ts).
    const team = await doc.send(
      new GetCommand({
        TableName: e2eStandIn,
        Key: { PK: CREATED_TEAM_PK, SK: "META" },
      }),
    );
    expect(team.Item).toBeDefined();

    const devMarker = await doc.send(
      new GetCommand({ TableName: devStandIn, Key: MARKER }),
    );
    expect(devMarker.Item).toEqual(MARKER);
    const devItems = await scanKeys(devStandIn);
    expect(devItems.some((i) => String(i.SK).startsWith("DAILY#"))).toBe(false);
  });

  it("creates and seeds the table when it does not exist yet (ET-D2)", async () => {
    await drop(e2eStandIn);
    expect(await exists(e2eStandIn)).toBe(false);
    await prepareE2eTable({
      endpoint,
      tableName: e2eStandIn,
      allowedTable: e2eStandIn,
      client: raw,
    });
    expect(await exists(e2eStandIn)).toBe(true);
    const items = await scanKeys(e2eStandIn);
    expect(items.some((i) => String(i.SK).startsWith("DAILY#"))).toBe(true);
  });
});

describe("prepareE2eTable guards (ET-D4, T-ET3)", () => {
  const spyClient = () => {
    const send = vi.fn(async () => ({}));
    return {
      client: { send, destroy: vi.fn() } as unknown as DynamoDBClient,
      send,
    };
  };

  it("refuses a non-local endpoint and sends no call", async () => {
    const { client, send } = spyClient();
    await expect(
      prepareE2eTable({
        endpoint: "https://dynamodb.us-east-1.amazonaws.com",
        tableName: e2eStandIn,
        allowedTable: e2eStandIn,
        client,
      }),
    ).rejects.toThrow(/non-local/i);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    "bedrock-usage",
    "bedrock-usage-probe-x",
    "bedrock-usage-probe-r5",
    "bedrock-usage-test-1-1-abc",
    devStandIn,
  ])(
    "refuses %s: not the allowed E2E table (default E2E_TABLE), no DeleteTable sent",
    async (name) => {
      const { client, send } = spyClient();
      await expect(
        prepareE2eTable({ endpoint, tableName: name, client }),
      ).rejects.toThrow(/refus/i);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("refuses the default table even when it is passed as the allowed name", async () => {
    const { client, send } = spyClient();
    await expect(
      prepareE2eTable({
        endpoint,
        tableName: "bedrock-usage",
        allowedTable: "bedrock-usage",
        client,
      }),
    ).rejects.toThrow(/refus/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a name that differs from the allowed one", async () => {
    const { client, send } = spyClient();
    await expect(
      prepareE2eTable({
        endpoint,
        tableName: devStandIn,
        allowedTable: e2eStandIn,
        client,
      }),
    ).rejects.toThrow(/refus/i);
    expect(send).not.toHaveBeenCalled();
    const devMarker = await doc.send(
      new GetCommand({ TableName: devStandIn, Key: MARKER }),
    );
    expect(devMarker.Item).toEqual(MARKER);
  });
});
