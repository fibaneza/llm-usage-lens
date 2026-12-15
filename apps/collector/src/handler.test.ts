import { BedrockPriceTableSchema } from "@llm-usage-lens/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  accountMeta,
  fakeCosts,
  fakeHourly,
  fakeRegistry,
  fakeUsage,
  fixedClock,
  recordingSink,
  runClock,
  spyLogger,
} from "../test/support/in-memory-ports";
import type { CollectorDeps } from "./handler";
import { runCollector } from "./handler";
import type { AccountDayUsage, CostLine } from "./ports";
import { AccountRegistryNotMigratedError } from "./sinks/account-registry";

// System Architecture - Lambda Collector Flow steps 1, 6 and 7, Collector code
// layout (Partial failure; Writes), Two-Day Refresh Strategy. Every test runs
// the handler against in-memory ports; nothing touches AWS.
const YESTERDAY = "2026-11-30";
const DAY_BEFORE_YESTERDAY = "2026-11-29";
const TODAY = "2026-12-01";
// The daily cost run starts in the 12:00 UTC hour (System Architecture - Cost
// Explorer once a day, unit CE1); the default clock is inside it so the
// existing cost-reading tests stay on the daily run.
const NOW = "2026-12-01T12:30:00.000Z";
const SONNET = "anthropic.claude-sonnet-4-20250514-v1:0";
const HAIKU = "anthropic.claude-haiku-4-5-20251001-v1:0";

const prices = BedrockPriceTableSchema.parse([
  {
    modelId: SONNET,
    effectiveFrom: "2026-01-01T00:00:00Z",
    input: 3,
    output: 15,
    section: "geo-and-in-region",
    region: "ap-southeast-2",
    source: "https://aws.amazon.com/bedrock/pricing/",
    recordedAt: "2026-11-14",
  },
]);

const accounts = [
  accountMeta(ACCOUNT_A, "a"),
  accountMeta(ACCOUNT_B, "b"),
  accountMeta(ACCOUNT_C, "c"),
];

const costLine = (
  accountId: string,
  usageType: string,
  amount: number,
  date = YESTERDAY,
): CostLine => ({
  accountId,
  date,
  usageType,
  service: "Amazon Bedrock",
  unit: "USD",
  amount,
  quantity: 1,
});

const sonnetUsage = (
  accountId: string,
  date = YESTERDAY,
  inputTokens = 1000,
): AccountDayUsage => ({
  accountId,
  date,
  models: {
    "claude-sonnet": {
      inputTokens,
      outputTokens: 0,
      invocations: 2,
      byUser: {},
      byService: {},
    },
  },
});

const sonnetCost = (accountId: string) => [
  costLine(accountId, "USE1-ClaudeSonnet-input-tokens", 6),
  costLine(accountId, "USE1-ClaudeSonnet-output-tokens", 4),
];

function setup(
  overrides: Partial<CollectorDeps> = {},
  options: { clock?: CollectorDeps["clock"] } = {},
) {
  const sink = recordingSink();
  const logger = spyLogger();
  const deps: CollectorDeps = {
    registry: fakeRegistry(accounts),
    costs: fakeCosts([
      ...sonnetCost(ACCOUNT_A),
      ...sonnetCost(ACCOUNT_B),
      ...sonnetCost(ACCOUNT_C),
    ]),
    cloudWatch: fakeUsage([
      sonnetUsage(ACCOUNT_A),
      sonnetUsage(ACCOUNT_B),
      sonnetUsage(ACCOUNT_C),
    ]),
    cloudTrail: fakeUsage([]),
    hourly: fakeHourly([]),
    sink,
    clock: options.clock ?? fixedClock(NOW),
    logger,
    prices,
    retentionDays: 365,
    ...overrides,
  };
  return { deps, sink, logger };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runCollector - a clean run (Lambda Collector Flow steps 1, 6, 7)", () => {
  it("writes one rollup per registered account and day with data, then one success sync status", async () => {
    const { deps, sink } = setup();
    const result = await runCollector(deps);

    expect(sink.items.map((i) => i.accountId).sort()).toEqual([
      ACCOUNT_C,
      ACCOUNT_B,
      ACCOUNT_A,
    ]);
    expect(sink.items.every((i) => i.date === YESTERDAY)).toBe(true);
    expect(sink.statuses).toHaveLength(1);
    expect(sink.statuses[0]).toMatchObject({
      status: "success",
      accountsTotal: 3,
      accountsSuccess: 3,
      accountsFailed: 0,
      errors: [],
    });
    expect(result.syncStatus).toEqual(sink.statuses[0]);
    expect(result.itemsWritten).toBe(3);
  });

  it("asks each source once per account for the two UTC days, yesterday through today (Two-Day Refresh Strategy)", async () => {
    const { deps } = setup();
    await runCollector(deps);
    for (const source of [deps.costs, deps.cloudWatch, deps.cloudTrail]) {
      const { calls } = source as unknown as {
        calls: { accountIds: string[]; range: { from: string; to: string } }[];
      };
      expect(calls.map((c) => c.accountIds).sort()).toEqual([
        [ACCOUNT_C],
        [ACCOUNT_B],
        [ACCOUNT_A],
      ]);
      // Two-Day Refresh Strategy, Measured (unit CL4): the run also covers
      // the day before yesterday, whose entries may still be unfinalised.
      for (const call of calls) {
        expect(call.range).toEqual({ from: DAY_BEFORE_YESTERDAY, to: TODAY });
      }
    }
  });

  it("records lastRunAt as the finish time, durationMs as the run length, and nextScheduledAt as the next UTC hour (step 7, T-CL16)", async () => {
    const { deps, sink } = setup({}, { clock: runClock(NOW, 1500) });
    await runCollector(deps);
    expect(sink.statuses[0]).toMatchObject({
      lastRunAt: "2026-12-01T12:30:01.500Z",
      durationMs: 1500,
      nextScheduledAt: "2026-12-01T13:00:00.000Z",
    });
  });
});

describe("runCollector - partial failure (Collector code layout - Partial failure, T-CL15)", () => {
  it("fails only the account whose source errors: the others are written, status is partial with one error per failed account", async () => {
    const failB = new Set([ACCOUNT_B]);
    const failC = new Set([ACCOUNT_C]);
    const { deps, sink } = setup({
      costs: fakeCosts(
        [
          ...sonnetCost(ACCOUNT_A),
          ...sonnetCost(ACCOUNT_B),
          ...sonnetCost(ACCOUNT_C),
        ],
        { failing: failB },
      ),
      cloudTrail: fakeUsage([], { failing: failC }),
    });
    const result = await runCollector(deps);

    expect(sink.items.map((i) => i.accountId)).toEqual([ACCOUNT_A]);
    const status = sink.statuses[0];
    expect(status).toMatchObject({
      status: "partial",
      accountsTotal: 3,
      accountsSuccess: 1,
      accountsFailed: 2,
    });
    expect(status?.errors.map((e) => e.accountId).sort()).toEqual([
      ACCOUNT_C,
      ACCOUNT_B,
    ]);
    expect(status?.errors.every((e) => e.message.length > 0)).toBe(true);
    expect(result.itemsWritten).toBe(1);
  });

  it("is an error when every account fails: no rollup is written, the status still is", async () => {
    const all = new Set([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const { deps, sink } = setup({
      cloudWatch: fakeUsage([], { failing: all }),
    });
    await runCollector(deps);

    expect(sink.items).toEqual([]);
    expect(sink.statuses).toHaveLength(1);
    expect(sink.statuses[0]).toMatchObject({
      status: "error",
      accountsTotal: 3,
      accountsSuccess: 0,
      accountsFailed: 3,
    });
    expect(sink.statuses[0]?.errors).toHaveLength(3);
  });
});

describe("runCollector - priceMissing is reported (Today's cost fallback)", () => {
  const todayRows = (accountId: string, key: string, modelId: string) => ({
    usage: {
      accountId,
      date: TODAY,
      models: {
        [key]: {
          inputTokens: 1_000_000,
          outputTokens: 0,
          invocations: 1,
          byUser: {},
          byService: {},
        },
      },
    } satisfies AccountDayUsage,
    hourly: {
      accountId,
      modelKey: key,
      modelId,
      hour: `${TODAY}T08:00:00Z`,
      inputTokens: 1_000_000,
      outputTokens: 0,
    },
  });

  it("warns once per account, day and model key with the account id and model key only, and counts them", async () => {
    const a = todayRows(ACCOUNT_A, "claude-sonnet", SONNET);
    const b = todayRows(ACCOUNT_B, "claude-haiku", HAIKU);
    const { deps, logger } = setup({
      costs: fakeCosts([]),
      cloudWatch: fakeUsage([a.usage, b.usage]),
      hourly: fakeHourly([a.hourly, b.hourly]),
      prices: [],
    });
    const result = await runCollector(deps);

    const warnings = logger.calls.filter(
      (c) => c.level === "warn" && c.event === "priceMissing",
    );
    expect(warnings.map((w) => w.fields)).toEqual(
      expect.arrayContaining([
        { accountId: ACCOUNT_A, modelKey: "claude-sonnet" },
        { accountId: ACCOUNT_B, modelKey: "claude-haiku" },
      ]),
    );
    expect(warnings).toHaveLength(2);
    expect(result.priceMissing).toBe(2);
  });

  it("raises no priceMissing warning and counts zero when every model is priced", async () => {
    const a = todayRows(ACCOUNT_A, "claude-sonnet", SONNET);
    const { deps, logger } = setup({
      costs: fakeCosts([]),
      cloudWatch: fakeUsage([a.usage]),
      hourly: fakeHourly([a.hourly]),
    });
    const result = await runCollector(deps);

    expect(logger.calls.some((c) => c.event === "priceMissing")).toBe(false);
    expect(result.priceMissing).toBe(0);
  });
});

describe("runCollector - a core failure is reported by error class only (Collector code layout, Partial failure; T-CL15, T-CL18; Rule 50.6)", () => {
  it("stores the error name for an account whose rollup fails schema validation, never the error text or 'collection failed'", async () => {
    const { deps, sink } = setup({
      cloudWatch: fakeUsage([
        sonnetUsage(ACCOUNT_A),
        sonnetUsage(ACCOUNT_B, YESTERDAY, -1000),
        sonnetUsage(ACCOUNT_C),
      ]),
    });
    await runCollector(deps);

    const status = sink.statuses[0];
    expect(status?.status).toBe("partial");
    expect(status?.errors).toEqual([
      { accountId: ACCOUNT_B, message: "ZodError" },
    ]);
  });
});

describe("runCollector - logging (Rule 50.6, T-CL18)", () => {
  it("warns for nonModel.unclassified and models.other with the usage type and account id only", async () => {
    const { deps, logger } = setup({
      costs: fakeCosts([
        costLine(ACCOUNT_A, "APS2-Mystery-Thing", 1),
        costLine(ACCOUNT_B, "APS2-Mystery-input-tokens", 1),
      ]),
      cloudWatch: fakeUsage([]),
    });
    await runCollector(deps);

    const fields = logger.calls
      .filter((c) => c.level === "warn")
      .map((c) => c.fields);
    expect(fields).toContainEqual({
      usageType: "APS2-Mystery-Thing",
      accountId: ACCOUNT_A,
    });
    expect(fields).toContainEqual({
      usageType: "APS2-Mystery-input-tokens",
      accountId: ACCOUNT_B,
    });
  });

  it("never passes an environment value or credential to the logger or into the stored sync errors, even when a source error echoes one", async () => {
    const secrets = {
      AWS_SECRET_ACCESS_KEY: ["test", "secret", "key", "7f3a91"].join("-"),
      AWS_SESSION_TOKEN: ["test", "session", "token", "c42d08"].join("-"),
      COST_EXPLORER_ROLE_ARN:
        "arn:aws:iam::123456789012:role/Distinct-Role-5b1e",
      EVENT_DATA_STORE_ID: "eds-distinct-93a7",
      DYNAMODB_TABLE_NAME: "distinct-table-d81f",
    };
    for (const [key, value] of Object.entries(secrets)) {
      vi.stubEnv(key, value);
    }
    const echo = (accountId: string) =>
      `assume role failed for ${accountId}: ${Object.values(secrets).join(" ")}`;
    const { deps, sink, logger } = setup({
      costs: fakeCosts(
        [
          ...sonnetCost(ACCOUNT_A),
          costLine(ACCOUNT_A, "APS2-Mystery-Thing", 1),
        ],
        { failing: new Set([ACCOUNT_B]), failureMessage: echo },
      ),
    });
    await runCollector(deps);

    const logged = JSON.stringify(logger.calls);
    const stored = JSON.stringify(sink.statuses);
    expect(logger.calls.length).toBeGreaterThan(0);
    for (const value of Object.values(secrets)) {
      expect(logged).not.toContain(value);
      expect(stored).not.toContain(value);
    }
  });
});

// T-CL32, CL6-D3 - System Architecture - The registry read: a registry that
// reports "not migrated" stops the run before any source call and before
// SyncStatus, so nothing is written.
describe("runCollector when the account registry is not migrated (T-CL32)", () => {
  it("rejects, calls no source and writes neither rollups nor SyncStatus", async () => {
    const costs = fakeCosts([]);
    const cloudWatch = fakeUsage([]);
    const cloudTrail = fakeUsage([]);
    const hourly = fakeHourly([]);
    const { deps, sink } = setup({
      registry: {
        activeAccounts: async () => {
          throw new AccountRegistryNotMigratedError();
        },
      },
      costs,
      cloudWatch,
      cloudTrail,
      hourly,
    });
    await expect(runCollector(deps)).rejects.toMatchObject({
      name: "AccountRegistryNotMigratedError",
    });
    expect(costs.calls).toHaveLength(0);
    expect(cloudWatch.calls).toHaveLength(0);
    expect(cloudTrail.calls).toHaveLength(0);
    expect(hourly.calls).toHaveLength(0);
    expect(sink.items).toHaveLength(0);
    expect(sink.statuses).toHaveLength(0);
  });
});

// Unit CE1 - System Architecture - Two-Day Refresh Strategy, "Cost Explorer once
// a day" (user, 2026-12-14); Known Limitations item 6. Boundary matrix.
describe("runCollector - Cost Explorer once a day (CE1)", () => {
  const sources = (deps: CollectorDeps) =>
    [deps.costs, deps.cloudWatch, deps.cloudTrail, deps.hourly] as unknown as {
      calls: { range: { from: string; to: string } }[];
    }[];
  const staleUsage = (accountId: string) => [
    sonnetUsage(accountId, DAY_BEFORE_YESTERDAY),
    sonnetUsage(accountId, YESTERDAY),
    sonnetUsage(accountId, TODAY),
  ];
  const todayHourly = {
    accountId: ACCOUNT_A,
    modelKey: "claude-sonnet",
    modelId: SONNET,
    hour: `${TODAY}T08:00:00Z`,
    inputTokens: 1_000_000,
    outputTokens: 0,
  };

  it.each([
    "2026-12-01T12:00:00.000Z",
    "2026-12-01T12:30:00.000Z",
    "2026-12-01T12:59:59.000Z",
  ])(
    "T-CE1-1: a run starting at %s calls Cost Explorer with the three-day window and writes those days",
    async (start) => {
      const { deps, sink } = setup(
        {
          registry: fakeRegistry([accounts[0]!]),
          cloudWatch: fakeUsage(staleUsage(ACCOUNT_A)),
          costs: fakeCosts([
            costLine(
              ACCOUNT_A,
              "USE1-ClaudeSonnet-input-tokens",
              6,
              DAY_BEFORE_YESTERDAY,
            ),
            costLine(ACCOUNT_A, "USE1-ClaudeSonnet-input-tokens", 6, YESTERDAY),
          ]),
        },
        { clock: fixedClock(start) },
      );
      await runCollector(deps);
      const costs = deps.costs as unknown as { calls: { range: unknown }[] };
      expect(costs.calls).toHaveLength(1);
      expect(costs.calls[0]?.range).toEqual({
        from: DAY_BEFORE_YESTERDAY,
        to: TODAY,
      });
      expect(sink.items.map((i) => i.date).sort()).toEqual([
        DAY_BEFORE_YESTERDAY,
        YESTERDAY,
        TODAY,
      ]);
    },
  );

  it.each([
    "2026-12-01T00:05:00.000Z",
    "2026-12-01T11:59:59.000Z",
    "2026-12-01T13:00:00.000Z",
    "2026-12-01T23:30:00.000Z",
  ])(
    "T-CE1-2: a run starting at %s never calls Cost Explorer, reads today only and writes today only",
    async (start) => {
      const { deps, sink } = setup(
        {
          registry: fakeRegistry([accounts[0]!]),
          cloudWatch: fakeUsage(staleUsage(ACCOUNT_A)),
          hourly: fakeHourly([todayHourly]),
        },
        { clock: fixedClock(start) },
      );
      await runCollector(deps);
      const [costs, cloudWatch, cloudTrail, hourly] = sources(deps);
      expect(costs?.calls).toHaveLength(0);
      for (const source of [cloudWatch, cloudTrail, hourly]) {
        expect(source?.calls).toHaveLength(1);
        expect(source?.calls[0]?.range).toEqual({ from: TODAY, to: TODAY });
      }
      expect(sink.items.map((i) => i.date)).toEqual([TODAY]);
      expect(sink.statuses[0]?.status).toBe("success");
    },
  );

  it("T-CE1-3: on a non-daily run today's model cost is the price-table estimate and costFinalized is false", async () => {
    const { deps, sink } = setup(
      {
        registry: fakeRegistry([accounts[0]!]),
        cloudWatch: fakeUsage([sonnetUsage(ACCOUNT_A, TODAY, 1_000_000)]),
        hourly: fakeHourly([todayHourly]),
      },
      { clock: fixedClock("2026-12-01T09:30:00.000Z") },
    );
    await runCollector(deps);
    const today = sink.items.find((i) => i.date === TODAY);
    expect(today?.costFinalized).toBe(false);
    expect(today?.models["claude-sonnet"]?.cost).toBeCloseTo(3, 6);
  });
});

// CR-D3 (implementation-phases - CR1): rollups are written per account as soon
// as they are built; a failed write is that account's failure.
describe("runCollector - writes per account (T-CR1-3, CR-D3)", () => {
  const ARN_TEXT = "arn:aws:iam::123456789012:role/Distinct-Write-Role-77c";

  it("T-CR1-3: a rejected write for one account leaves the others written, status partial, error names 'rollup write' without the message", async () => {
    const batches: string[][] = [];
    const base = recordingSink();
    const sink: typeof base = {
      ...base,
      async writeRollups(batch) {
        batches.push(batch.map((i) => i.accountId));
        if (batch.some((i) => i.accountId === ACCOUNT_A)) {
          throw new Error(`write failed for ${ARN_TEXT}`);
        }
        await base.writeRollups(batch);
      },
    };
    const { deps, logger } = setup({ sink });
    await runCollector(deps);

    expect(batches.every((b) => new Set(b).size === 1)).toBe(true);
    expect(base.items.map((i) => i.accountId).sort()).toEqual(
      [ACCOUNT_B, ACCOUNT_C].sort(),
    );
    const status = base.statuses[0];
    expect(status).toMatchObject({
      status: "partial",
      accountsSuccess: 2,
      accountsFailed: 1,
    });
    expect(status?.errors).toHaveLength(1);
    expect(status?.errors[0]?.accountId).toBe(ACCOUNT_A);
    expect(status?.errors[0]?.message).toMatch(/rollup write/);
    expect(JSON.stringify([status, logger.calls])).not.toContain(ARN_TEXT);
  });
});

// CR-D4 (implementation-phases - CR1): the run's status and a cost-run failure
// are logged, never an error message (Rule 50.6, T-CL18).
describe("runCollector - a failed run is visible (T-CR1-4, CR-D4)", () => {
  const eventsOf = (logger: ReturnType<typeof spyLogger>, name: string) =>
    logger.calls.filter((c) => c.event === name);
  const ARN_TEXT = "arn:aws:iam::123456789012:role/Distinct-Cost-Role-31d";

  it.each([
    ["success", new Set<string>()],
    ["partial", new Set([ACCOUNT_B])],
    ["error", new Set([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C])],
  ] as const)(
    "T-CR1-4: runComplete carries status %s",
    async (status, failing) => {
      const { deps, logger } = setup({
        cloudWatch: fakeUsage(
          [
            sonnetUsage(ACCOUNT_A),
            sonnetUsage(ACCOUNT_B),
            sonnetUsage(ACCOUNT_C),
          ],
          { failing },
        ),
      });
      await runCollector(deps);
      const done = eventsOf(logger, "runComplete");
      expect(done).toHaveLength(1);
      expect(done[0]?.fields).toEqual({ status });
    },
  );

  it("T-CR1-4: on the cost run, an account whose cost source failed logs costRunFailed with the account id only", async () => {
    const { deps, logger } = setup({
      costs: fakeCosts(sonnetCost(ACCOUNT_A), {
        failing: new Set([ACCOUNT_B]),
      }),
    });
    await runCollector(deps);
    expect(eventsOf(logger, "costRunFailed").map((c) => c.fields)).toEqual([
      { accountId: ACCOUNT_B },
    ]);
  });

  it("T-CR1-4: costRunFailed is not logged on a non-cost run, nor when a different source failed", async () => {
    const off = setup(
      { cloudWatch: fakeUsage([], { failing: new Set([ACCOUNT_A]) }) },
      { clock: fixedClock("2026-12-01T09:30:00.000Z") },
    );
    await runCollector(off.deps);
    expect(eventsOf(off.logger, "costRunFailed")).toEqual([]);

    const other = setup({
      cloudWatch: fakeUsage([], { failing: new Set([ACCOUNT_A]) }),
    });
    await runCollector(other.deps);
    expect(eventsOf(other.logger, "costRunFailed")).toEqual([]);
  });

  it("T-CR1-4: accountFailed carries the failed source and the error class name", async () => {
    const { deps, logger } = setup({
      cloudWatch: fakeUsage([], { failing: new Set([ACCOUNT_A]) }),
    });
    await runCollector(deps);
    expect(eventsOf(logger, "accountFailed").map((c) => c.fields)).toEqual([
      {
        accountId: ACCOUNT_A,
        source: "cloudwatch source",
        errorClass: "Error",
      },
    ]);
  });

  it("T-CR1-4: no logged field holds the thrown error's message (Rule 50.6)", async () => {
    const { deps, logger } = setup({
      costs: fakeCosts(sonnetCost(ACCOUNT_A), {
        failing: new Set([ACCOUNT_B]),
        failureMessage: (id) => `assume ${ARN_TEXT} failed for ${id}`,
      }),
    });
    await runCollector(deps);
    expect(logger.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(logger.calls)).not.toContain(ARN_TEXT);
    expect(JSON.stringify(logger.calls)).not.toContain("assume");
  });
});

// CR-D5 (implementation-phases - CR1): a manual backfill is the second
// argument `{ backfill: { from, to } }` (the Lambda entry parses the event).
describe("runCollector - manual backfill (T-CR1-6, CR-D5)", () => {
  const NON_COST_HOUR = "2026-12-01T09:30:00.000Z";
  const BACKFILL = { from: "2026-11-25", to: "2026-11-27" };
  const callsOf = (source: unknown) =>
    (source as { calls: { range: unknown }[] }).calls;

  it("T-CR1-6: a valid range sets the range of every source and reads Cost Explorer at a non-12 UTC hour", async () => {
    const { deps, sink } = setup(
      {
        registry: fakeRegistry([accounts[0]!]),
        cloudWatch: fakeUsage([sonnetUsage(ACCOUNT_A, "2026-11-26")]),
        costs: fakeCosts([
          costLine(
            ACCOUNT_A,
            "USE1-ClaudeSonnet-input-tokens",
            6,
            "2026-11-26",
          ),
        ]),
      },
      { clock: fixedClock(NON_COST_HOUR) },
    );
    await runCollector(deps, { backfill: BACKFILL });
    for (const source of [
      deps.costs,
      deps.cloudWatch,
      deps.cloudTrail,
      deps.hourly,
    ]) {
      expect(callsOf(source)).toHaveLength(1);
      expect(callsOf(source)[0]?.range).toEqual(BACKFILL);
    }
    expect(sink.items.map((i) => i.date)).toEqual(["2026-11-26"]);
  });

  it.each([
    ["to equals today (UTC)", { from: "2026-12-01", to: "2026-12-01" }],
    ["fourteen days inclusive", { from: "2026-11-18", to: "2026-12-01" }],
  ])("T-CR1-6: accepts a range where %s", async (_name, backfill) => {
    const { deps } = setup({}, { clock: fixedClock(NON_COST_HOUR) });
    await expect(runCollector(deps, { backfill })).resolves.toBeDefined();
  });

  it.each([
    ["reversed", { from: "2026-11-27", to: "2026-11-25" }],
    ["a future to", { from: "2026-11-30", to: "2026-12-02" }],
    ["a span over 14 days", { from: "2026-11-01", to: "2026-11-30" }],
    ["a malformed date", { from: "2026-11-5", to: "2026-11-27" }],
    ["an impossible date", { from: "2026-02-30", to: "2026-11-27" }],
  ])(
    "T-CR1-6: rejects %s before any source is called or anything is written",
    async (_name, backfill) => {
      const { deps, sink } = setup({}, { clock: fixedClock(NON_COST_HOUR) });
      await expect(runCollector(deps, { backfill })).rejects.toThrow();
      for (const source of [
        deps.costs,
        deps.cloudWatch,
        deps.cloudTrail,
        deps.hourly,
      ]) {
        expect(callsOf(source)).toHaveLength(0);
      }
      expect(sink.items).toEqual([]);
      expect(sink.statuses).toEqual([]);
    },
  );
});
