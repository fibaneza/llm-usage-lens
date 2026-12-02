import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fakeTableClient } from "../apps/dashboard/test/fakes/fake-dynamodb-tables";
import { cleanTestTables } from "./clean-test-tables";

// Testing guide - Stale test tables: ET-D7 (`db:clean-test-tables`, `--all`),
// ET-D8 (prefix `bedrock-usage-test-` only, non-local refused first); T-ET5.
const HOUR = 3_600_000;
const NOW = new Date("2026-12-03T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const LOCAL = "http://localhost:8010";
const STALE = "bedrock-usage-test-1111-2-aaaaaaaa";
const YOUNG = "bedrock-usage-test-2222-1-bbbbbbbb";
const PROTECTED = [
  "bedrock-usage",
  "bedrock-usage-e2e",
  "bedrock-usage-probe-r5",
  "bedrock-usage-testing",
];
const tables = () => [
  { name: STALE, createdAt: ago(4 * HOUR) },
  { name: YOUNG, createdAt: ago(1 * HOUR) },
  ...PROTECTED.map((name) => ({ name, createdAt: ago(240 * HOUR) })),
];

describe("cleanTestTables (ET-D7, ET-D8, T-ET5)", () => {
  it("without --all deletes only the stale test table (T-ET5)", async () => {
    const fake = fakeTableClient(tables());
    const deleted = await cleanTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
    });
    expect(deleted).toEqual([STALE]);
    expect(fake.deleted).toEqual([STALE]);
  });

  it("--all also deletes the young test table and none of the protected names (T-ET5)", async () => {
    const fake = fakeTableClient(tables());
    const deleted = await cleanTestTables({
      client: fake.client,
      endpoint: LOCAL,
      now: NOW,
      all: true,
    });
    expect([...deleted].sort()).toEqual([STALE, YOUNG].sort());
    expect([...fake.deleted].sort()).toEqual([STALE, YOUNG].sort());
    for (const name of PROTECTED) {
      expect(fake.calls.filter((c) => c.endsWith(`:${name}`))).toEqual([]);
    }
  });

  it.each([false, true])(
    "refuses a non-local endpoint before any call (all=%s) (ET-D8, T-ET5)",
    async (all) => {
      const fake = fakeTableClient(tables());
      await expect(
        cleanTestTables({
          client: fake.client,
          endpoint: "https://dynamodb.us-east-1.amazonaws.com",
          now: NOW,
          all,
        }),
      ).rejects.toThrow(/non-local/i);
      expect(fake.calls).toEqual([]);
    },
  );
});

describe("clean-test-tables CLI (ET-D7, ET-D8)", () => {
  it("--all against a non-local DYNAMODB_ENDPOINT exits non-zero, saying non-local, without a call", () => {
    const root = join(__dirname, "..");
    const result = spawnSync(
      join(root, "node_modules", ".bin", "tsx"),
      [join(__dirname, "clean-test-tables.ts"), "--all"],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          DYNAMODB_ENDPOINT: "https://dynamodb.example.invalid",
        },
        timeout: 60_000,
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/non-local/i);
  });
});
