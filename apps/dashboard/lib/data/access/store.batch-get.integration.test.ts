import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";
import { recordCommands } from "@/test/support/command-log";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

import { batchGetItems } from "./store";

// Source: implementation-phases - Performance and caching, T-PF1-4 (at most one
// BatchGetItem command per 100 keys, unprocessed keys retried); Rule 20.6-style
// loop on the unprocessed set.
//
// Contract (lib/data/access/store.ts):
//   batchGetItems(keys: ReadonlyArray<{ PK: string; SK: string }>)
//     : Promise<Record<string, unknown>[]>
//   returns the items that exist (any order, absent keys omitted, duplicate
//   keys read once); no command at all for an empty list; chunks of 100;
//   re-sends UnprocessedKeys until none remain.
const key = (n: number) => ({ PK: `BATCHTEST#${n}`, SK: "META" });

beforeAll(ensureTestTable);
beforeEach(clearTable);

describe("batchGetItems (T-PF1-4)", () => {
  it("reads nothing and sends no command for an empty list", async () => {
    const { result, commands } = await recordCommands(() => batchGetItems([]));
    expect(result).toEqual([]);
    expect(commands).toEqual([]);
  });

  it("returns the existing items only and de-duplicates keys", async () => {
    await putRaw({ ...key(1), n: 1 });
    await putRaw({ ...key(2), n: 2 });
    const { result, commands } = await recordCommands(() =>
      batchGetItems([key(1), key(2), key(3), key(1)]),
    );
    expect(result.map((i) => i.n).sort()).toEqual([1, 2]);
    expect(commands.map((c) => c.name)).toEqual(["BatchGetCommand"]);
  });

  it("sends one command per 100 keys", async () => {
    await putRaw({ ...key(0), n: 0 });
    await putRaw({ ...key(250), n: 250 });
    const keys = Array.from({ length: 251 }, (_, i) => key(i));
    const { result, commands } = await recordCommands(() =>
      batchGetItems(keys),
    );
    expect(commands.filter((c) => c.name === "BatchGetCommand")).toHaveLength(
      3,
    );
    expect(result.map((i) => i.n).sort()).toEqual([0, 250]);
  });

  it("re-sends unprocessed keys until every key is answered", async () => {
    for (const n of [1, 2, 3, 4]) await putRaw({ ...key(n), n });
    const client = getDocumentClient();
    const original = client.send.bind(client) as (c: unknown) => Promise<{
      Responses?: Record<string, Record<string, unknown>[]>;
    }>;
    const table = getTableName();
    let sends = 0;
    const spy = vi.spyOn(client, "send").mockImplementation((async (
      command: object,
    ) => {
      if (!(command instanceof BatchGetCommand)) return original(command);
      sends += 1;
      const wanted = command.input.RequestItems?.[table]?.Keys ?? [];
      if (sends > 2 || wanted.length < 2) return original(command);
      // Answer only the first key; report the rest as unprocessed.
      const answered = await original(
        new BatchGetCommand({
          RequestItems: { [table]: { Keys: wanted.slice(0, 1) } },
        }),
      );
      return {
        ...answered,
        UnprocessedKeys: { [table]: { Keys: wanted.slice(1) } },
      };
    }) as unknown as typeof client.send);
    try {
      const result = await batchGetItems([key(1), key(2), key(3), key(4)]);
      expect(result.map((i) => i.n).sort()).toEqual([1, 2, 3, 4]);
      expect(sends).toBeGreaterThanOrEqual(3);
    } finally {
      spy.mockRestore();
    }
  });
});
