import { describe, expect, it } from "vitest";

import { fakeTableClient } from "../fakes/fake-dynamodb-tables";
import { sweepStaleTestTables } from "./integration-global-setup";

// Testing guide - Stale test tables: ET-D6 (3 hours, CreationDateTime),
// ET-D8 (only the `bedrock-usage-test-` prefix, non-local refused); T-ET4.
// Fake client with an injected clock: no table is real, so the protected
// names are never at risk.
const HOUR = 3_600_000;
const NOW = new Date("2026-12-03T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const LOCAL = "http://localhost:8010";

const STALE = "bedrock-usage-test-1111-2-aaaaaaaa";
const YOUNG = "bedrock-usage-test-2222-1-bbbbbbbb";
const OWN = "bedrock-usage-test-4242-3-cccccccc";
const OWN_BASE = "bedrock-usage-test-4242";
const PROTECTED = [
  "bedrock-usage",
  "bedrock-usage-e2e",
  "bedrock-usage-probe-r5",
  "bedrock-usage-testing",
  "bedrock-usage-test",
];

const protectedTables = PROTECTED.map((name) => ({
  name,
  createdAt: ago(240 * HOUR),
}));

describe("sweepStaleTestTables (ET-D6, ET-D8, T-ET4)", () => {
  it("deletes only the stale test table: not a young one, not this run's own, none of the protected names (T-ET4)", async () => {
    const fake = fakeTableClient([
      { name: STALE, createdAt: ago(4 * HOUR) },
      { name: YOUNG, createdAt: ago(1 * HOUR) },
      { name: OWN, createdAt: ago(5 * HOUR) },
      ...protectedTables,
    ]);
    const deleted = await sweepStaleTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      keep: [OWN_BASE],
    });
    expect(deleted).toEqual([STALE]);
    expect(fake.deleted).toEqual([STALE]);
  });

  it("never sends a call that names a protected table (ET-D8)", async () => {
    const fake = fakeTableClient([
      { name: STALE, createdAt: ago(4 * HOUR) },
      ...protectedTables,
    ]);
    await sweepStaleTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      keep: [],
    });
    for (const name of PROTECTED) {
      expect(fake.calls.filter((c) => c.endsWith(`:${name}`))).toEqual([]);
    }
  });

  it("keeps a table of exactly 3 hours and deletes one older by a millisecond (ET-D6 'more than 3 hours')", async () => {
    const fake = fakeTableClient([
      { name: "bedrock-usage-test-1-1-edge", createdAt: ago(3 * HOUR) },
      { name: "bedrock-usage-test-2-1-over", createdAt: ago(3 * HOUR + 1) },
    ]);
    await sweepStaleTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      keep: [],
    });
    expect(fake.deleted).toEqual(["bedrock-usage-test-2-1-over"]);
  });

  it("honours maxAgeMs", async () => {
    const fake = fakeTableClient([{ name: YOUNG, createdAt: ago(1 * HOUR) }]);
    await sweepStaleTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      maxAgeMs: 30 * 60_000,
      keep: [],
    });
    expect(fake.deleted).toEqual([YOUNG]);
  });

  it("follows ListTables pagination (ET-D6)", async () => {
    const names = ["a", "b", "c", "d", "e"].map(
      (s) => `bedrock-usage-test-9-1-${s}`,
    );
    const fake = fakeTableClient(
      names.map((name) => ({ name, createdAt: ago(10 * HOUR) })),
      2,
    );
    await sweepStaleTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      keep: [],
    });
    expect([...fake.deleted].sort()).toEqual(names);
  });

  it("refuses a non-local endpoint before any call (ET-D8, T-ET4)", async () => {
    const fake = fakeTableClient([{ name: STALE, createdAt: ago(4 * HOUR) }]);
    await expect(
      sweepStaleTestTables({
        client: fake.client,
        endpoint: "https://dynamodb.us-east-1.amazonaws.com",
        now: NOW,
        keep: [],
      }),
    ).rejects.toThrow(/non-local/i);
    expect(fake.calls).toEqual([]);
  });
});
