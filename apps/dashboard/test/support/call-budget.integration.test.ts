import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";
import { countCalls } from "@/test/support/call-budget";
import { seedLiteLLMConnection } from "@/test/support/invite-accept-support";
import { ensureTestTable } from "@/test/support/test-support";

// Source: T-PF0-1 (implementation-phases - Performance and caching): the
// helper counts every command sent through getDocumentClient() by command name,
// every upstream LiteLLM call by operation, and nothing from another invocation.
beforeAll(async () => {
  await ensureTestTable();
  await seedLiteLLMConnection();
});

describe("countCalls (T-PF0-1)", () => {
  it("counts each DynamoDB command by name and each LiteLLM call by operation, exactly once", async () => {
    const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const doc = getDocumentClient();
    const TableName = getTableName();
    const { counts, result } = await countCalls(async () => {
      await doc.send(
        new PutCommand({ TableName, Item: { PK: "PF0", SK: "a" } }),
      );
      await doc.send(
        new GetCommand({ TableName, Key: { PK: "PF0", SK: "a" } }),
      );
      await doc.send(
        new GetCommand({ TableName, Key: { PK: "PF0", SK: "a" } }),
      );
      await doc.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: "PK = :p",
          ExpressionAttributeValues: { ":p": "PF0" },
        }),
      );
      await fetch("http://litellm.test:4000/team/list?x=1");
      await fetch("http://litellm.test:4000/team/list");
      await fetch("http://litellm.test:4000/user/new", { method: "POST" });
      return "done";
    });
    expect(result).toBe("done");
    expect(counts.dynamoByCommand).toEqual({
      PutCommand: 1,
      GetCommand: 2,
      QueryCommand: 1,
    });
    expect(counts.dynamo).toBe(4);
    expect(counts.litellmByOperation).toEqual({
      "GET /team/list": 2,
      "POST /user/new": 1,
    });
    expect(counts.litellm).toBe(3);
    expect(upstream).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it("lets a fetch to a host other than the stored LiteLLM connection pass through uncounted", async () => {
    const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const { counts } = await countCalls(async () => {
      await fetch("http://other.test:4000/team/list");
      await fetch("http://litellm.test:4000/team/list");
    });
    expect(counts.litellmByOperation).toEqual({ "GET /team/list": 1 });
    expect(counts.litellm).toBe(1);
    expect(upstream).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("counts nothing from before or after the invocation, and restores the client", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}")),
    );
    const doc = getDocumentClient();
    const TableName = getTableName();
    const get = () =>
      doc.send(new GetCommand({ TableName, Key: { PK: "PF0", SK: "a" } }));
    await get();
    const first = await countCalls(get);
    await get();
    const second = await countCalls(async () => undefined);
    expect(first.counts.dynamo).toBe(1);
    expect(second.counts).toEqual({
      dynamo: 0,
      litellm: 0,
      dynamoByCommand: {},
      litellmByOperation: {},
    });
    vi.unstubAllGlobals();
  });
});
