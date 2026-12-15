import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTOR_REGION } from "@llm-usage-lens/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CollectorConfig } from "./config";
import * as handlerModule from "./handler";
import { createLambdaHandler } from "./lambda";
import type { LambdaFactories } from "./lambda";

// Source: docs/specs/2026-05-15-implementation-phases.md - Round 5, unit CL5
// Verify: the Lambda entry calls loadConfig (the T-CL19 region guard) before
// building any client, and builds clients through the default credential
// chain only. Placeholder ids only (Rule 50.9).
// Passes through to the real runCollector unless a test overrides it.
vi.mock("./handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./handler")>();
  return { ...actual, runCollector: vi.fn(actual.runCollector) };
});

const VALID_ENV = {
  DYNAMODB_TABLE_NAME: "bedrock-usage",
  AWS_REGION: COLLECTOR_REGION,
  COST_EXPLORER_ROLE_ARN: "arn:aws:iam::111122223333:role/CostExplorerReadRole",
  EVENT_DATA_STORE_ID: "eds-0000",
};

function fakeFactories(calls: string[]): LambdaFactories {
  return {
    documentClient: vi.fn((config: CollectorConfig) => {
      calls.push(`documentClient:${config.region}`);
      return {} as ReturnType<LambdaFactories["documentClient"]>;
    }),
    sources: vi.fn(() => {
      calls.push("sources");
      throw new Error("stop after wiring");
    }),
  };
}

describe("Lambda entry (implementation-phases - Round 5, CL5 Verify; T-CL19)", () => {
  it("refuses a region other than COLLECTOR_REGION before building any client", async () => {
    const calls: string[] = [];
    const factories = fakeFactories(calls);
    const handler = createLambdaHandler(
      { ...VALID_ENV, AWS_REGION: "us-east-1" },
      factories,
    );
    await expect(handler()).rejects.toThrow(/AWS_REGION/);
    expect(calls).toEqual([]);
  });

  it("refuses a missing table name before building any client", async () => {
    const calls: string[] = [];
    const env = { ...VALID_ENV, DYNAMODB_TABLE_NAME: undefined };
    const handler = createLambdaHandler(env, fakeFactories(calls));
    await expect(handler()).rejects.toThrow(/DYNAMODB_TABLE_NAME/);
    expect(calls).toEqual([]);
  });

  it("builds the clients from the validated configuration, in the collector region", async () => {
    const calls: string[] = [];
    const handler = createLambdaHandler(VALID_ENV, fakeFactories(calls));
    await expect(handler()).rejects.toThrow("stop after wiring");
    expect(calls).toEqual([`documentClient:${COLLECTOR_REGION}`, "sources"]);
  });

  it("names no environment value in the configuration error (Rule 50.6)", async () => {
    const handler = createLambdaHandler(
      { ...VALID_ENV, COST_EXPLORER_ROLE_ARN: "not-an-arn-secret-value" },
      fakeFactories([]),
    );
    await expect(handler()).rejects.not.toThrow(/secret-value/);
  });
});

describe("Lambda entry - default credential chain only (Rule 50.1; CL5 Verify)", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "lambda.ts"),
    "utf8",
  );

  it("passes no credentials, access key or endpoint to an AWS client", () => {
    expect(source).not.toMatch(/credentials\s*:/);
    expect(source).not.toMatch(/accessKeyId|secretAccessKey|sessionToken/);
    expect(source).not.toMatch(/endpoint\s*:/);
  });
});

// CR-D5 (implementation-phases - CR1): the Lambda entry receives the event; a
// `{ backfill: { from, to } }` event is validated here and handed to
// runCollector as its second argument `{ backfill }`; a scheduled event has no
// backfill key and runs as before. Time is fixed (Rule 60.24).
describe("Lambda entry - backfill event (T-CR1-6, CR-D5)", () => {
  const run = vi.mocked(handlerModule.runCollector);
  const RESULT = {} as Awaited<ReturnType<typeof handlerModule.runCollector>>;
  const wired = (): LambdaFactories => ({
    documentClient: () => ({}) as ReturnType<LambdaFactories["documentClient"]>,
    sources: () =>
      ({
        costs: { costs: async () => [] },
        cloudWatch: { usage: async () => [] },
        cloudTrail: { usage: async () => [] },
        hourly: { hourly: async () => [] },
        prices: [],
      }) as unknown as ReturnType<LambdaFactories["sources"]>,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T09:30:00.000Z"));
    run.mockReset();
    run.mockResolvedValue(RESULT);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("T-CR1-6: a valid backfill event is passed to runCollector as options.backfill", async () => {
    const backfill = { from: "2026-11-25", to: "2026-11-27" };
    const handler = createLambdaHandler(VALID_ENV, wired());
    await handler({ backfill });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1]).toEqual({ backfill });
  });

  it("T-CR1-6: a scheduled EventBridge event behaves exactly as today (no backfill)", async () => {
    const handler = createLambdaHandler(VALID_ENV, wired());
    await handler({ source: "aws.events", "detail-type": "Scheduled Event" });
    await handler();
    expect(run).toHaveBeenCalledTimes(2);
    for (const call of run.mock.calls) {
      expect(call[1]?.backfill).toBeUndefined();
    }
  });

  it.each([
    ["reversed", { backfill: { from: "2026-11-27", to: "2026-11-25" } }],
    ["a future to", { backfill: { from: "2026-11-30", to: "2026-12-02" } }],
    [
      "a span over 14 days",
      { backfill: { from: "2026-11-01", to: "2026-11-30" } },
    ],
    ["a malformed date", { backfill: { from: "2026-11-5", to: "2026-11-27" } }],
    ["a junk type", { backfill: "yesterday" }],
  ])(
    "T-CR1-6: rejects %s before any source is called",
    async (_name, event) => {
      const handler = createLambdaHandler(VALID_ENV, wired());
      await expect(handler(event)).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    },
  );
});
