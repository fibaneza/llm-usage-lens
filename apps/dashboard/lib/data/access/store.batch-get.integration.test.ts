import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";
import { recordCommands } from "@/test/support/command-log";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

import { batchGetBackoffMs, batchGetItems } from "./store";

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

// Source: implementation-phases - Performance and caching, decision 2026-12-09
// (T-PF1-4); Rule 60.24 (fake timers, no flaky randomness: Math.random pinned).
//
// Contract (lib/data/access/store.ts):
//   export function batchGetBackoffMs(attempt: number): number
//     upper bound of the wait before retry number `attempt` (1 = first retry):
//     min(1000, 50 * 2 ** (attempt - 1)). batchGetItems waits a delay in
//     [0, batchGetBackoffMs(attempt)] (full jitter allowed) via setTimeout
//     before each retry, never before the first send.
describe("batchGetItems backoff (PERF follow-up F2)", () => {
  beforeEach(() => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("batchGetBackoffMs doubles from 50 ms and caps at 1000 ms", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(batchGetBackoffMs)).toEqual([
      50, 100, 200, 400, 800, 1000, 1000, 1000,
    ]);
  });

  function stubUnprocessed(limit: number) {
    const client = getDocumentClient();
    const table = getTableName();
    const state = { sends: 0 };
    const spy = vi.spyOn(client, "send").mockImplementation((async (
      command: object,
    ) => {
      if (!(command instanceof BatchGetCommand)) return {};
      state.sends += 1;
      const wanted = command.input.RequestItems?.[table]?.Keys ?? [];
      if (state.sends > limit) return { Responses: { [table]: [] } };
      return {
        Responses: { [table]: [] },
        UnprocessedKeys: { [table]: { Keys: wanted } },
      };
    }) as unknown as typeof client.send);
    return { state, spy };
  }

  it("waits before a retry but not before the first send (exponential backoff)", async () => {
    vi.useFakeTimers();
    const { state, spy } = stubUnprocessed(1);
    try {
      const done = batchGetItems([key(1)]);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.sends).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(done).resolves.toEqual([]);
      expect(state.sends).toBe(2);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not retry until the timer is advanced (a pending backoff timer exists)", async () => {
    vi.useFakeTimers();
    const { state, spy } = stubUnprocessed(1);
    try {
      const done = batchGetItems([key(1)]);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.sends).toBe(1);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await vi.runAllTimersAsync();
      await done;
      expect(state.sends).toBe(2);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  // Upper bound of full jitter: Math.random pinned to 0.999.
  it("with maximal jitter the first retry fires by batchGetBackoffMs(1) ms, not before", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    vi.useFakeTimers();
    const { state, spy } = stubUnprocessed(1);
    try {
      const done = batchGetItems([key(1)]);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.sends).toBe(1);
      await vi.advanceTimersByTimeAsync(batchGetBackoffMs(1) - 2);
      expect(state.sends).toBe(1);
      await vi.advanceTimersByTimeAsync(2);
      await expect(done).resolves.toEqual([]);
      expect(state.sends).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("still throws after 8 attempts, with backoff waits between them", async () => {
    vi.useFakeTimers();
    const { state, spy } = stubUnprocessed(Number.POSITIVE_INFINITY);
    try {
      const done = batchGetItems([key(1)]);
      const settled = expect(done).rejects.toThrow(/unprocessed/i);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.sends).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      expect(state.sends).toBe(8);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});
