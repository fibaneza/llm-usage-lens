import {
  BedrockPriceTableSchema,
  DailyRollupItemSchema,
} from "@llm-usage-lens/shared";
import type { AccountMeta } from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import type {
  AccountDayUsage,
  CostLine,
  ModelUsage,
  TokenCounts,
} from "../ports";
import type { HourlyTokens } from "./fallback";
import { buildRollups } from "./rollup";
import type { BuildRollupsInput } from "./rollup";

// System Architecture - Lambda Collector Flow steps 1, 5 and 6, Two-Day
// Refresh Strategy, Collector code layout - Writes; Data Model - DailyRollup,
// Non-Model Charges Rules 1 and 5 (T-CL5: cost = sum of the stored rounded
// entries; T-CL9: which accounts get a rollup; T-CL10: yesterday finalised,
// today not). Hand-written inputs; test prices only.
const REG_A = "123456789012";
const REG_B = "111122223333";
const UNREGISTERED = "000000000000";
const YESTERDAY = "2026-11-30";
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:30:00Z");
const SONNET = "anthropic.claude-sonnet-4-20250514-v1:0";

const account = (accountId: string, suffix: string): AccountMeta => ({
  accountId,
  accountName: `Account ${suffix}`,
  departmentId: `dept-${suffix}`,
  departmentName: `Department ${suffix}`,
  teamId: `team-${suffix}`,
  teamName: `Team ${suffix}`,
  region: "ap-southeast-2",
  active: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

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

const line = (
  usageType: string,
  amount: number,
  overrides: Partial<CostLine> = {},
): CostLine => ({
  accountId: REG_A,
  date: YESTERDAY,
  usageType,
  service: "Amazon Bedrock",
  unit: "USD",
  amount,
  quantity: 1,
  ...overrides,
});

const counts = (
  inputTokens: number,
  outputTokens: number,
  invocations = 1,
) => ({
  inputTokens,
  outputTokens,
  invocations,
});

const usage = (
  accountId: string,
  date: string,
  models: Record<string, TokenCounts & Partial<ModelUsage>>,
): AccountDayUsage => ({
  accountId,
  date,
  models: Object.fromEntries(
    Object.entries(models).map(([key, value]) => [
      key,
      { byUser: {}, byService: {}, ...value },
    ]),
  ),
});

function run(overrides: Partial<BuildRollupsInput> = {}) {
  return buildRollups({
    accounts: [account(REG_A, "a"), account(REG_B, "b")],
    costLines: [],
    cloudWatch: [],
    cloudTrail: [],
    hourly: [] as HourlyTokens[],
    prices,
    now: NOW,
    retentionDays: 365,
    ...overrides,
  });
}

const SONNET_ROWS = [
  line("USE1-ClaudeSonnet-input-tokens", 6),
  line("USE1-ClaudeSonnet-output-tokens", 4),
];

describe("buildRollups - the item (Lambda Collector Flow step 6; Data Model - DailyRollup)", () => {
  const { items } = run({
    costLines: SONNET_ROWS,
    cloudWatch: [
      usage(REG_A, YESTERDAY, { "claude-sonnet": counts(1000, 500, 4) }),
    ],
    cloudTrail: [
      usage(REG_A, YESTERDAY, {
        "claude-sonnet": {
          ...counts(1000, 500, 4),
          byUser: {
            "AWSReservedSSO_Dev_abc/Alice@Example.com": counts(750, 0, 3),
          },
          byService: { _untagged: counts(750, 0, 3) },
        },
      }),
    ],
  });
  const item = items[0];

  it("builds one item whose keys, date and account snapshot follow the Entity Map", () => {
    expect(items).toHaveLength(1);
    expect(item).toMatchObject({
      PK: `ACCT#${REG_A}`,
      SK: `DAILY#${YESTERDAY}`,
      gsi1pk: `DATE#${YESTERDAY}`,
      gsi1sk: `ACCT#${REG_A}`,
      date: YESTERDAY,
      accountId: REG_A,
      departmentId: "dept-a",
      departmentName: "Department a",
      teamId: "team-a",
      teamName: "Team a",
      costFinalized: true,
      lastUpdatedAt: "2026-12-01T09:30:00.000Z",
    });
  });

  it("is valid for DailyRollupItemSchema, the write-side gate", () => {
    expect(DailyRollupItemSchema.safeParse(item).success).toBe(true);
  });

  it("sets expiresAt to lastUpdatedAt plus the configured retention days, in epoch seconds", () => {
    const base = Math.floor(NOW.getTime() / 1000);
    expect(item?.expiresAt).toBe(base + 365 * 86400);
    expect(
      run({
        costLines: SONNET_ROWS,
        retentionDays: 30,
      }).items[0]?.expiresAt,
    ).toBe(base + 30 * 86400);
  });

  it("takes token and invocation totals from CloudWatch model usage only", () => {
    expect(item).toMatchObject({
      inputTokens: 1000,
      outputTokens: 500,
      invocations: 4,
    });
    expect(item?.models["claude-sonnet"]).toMatchObject({
      cost: 10,
      costEstimated: false,
      inputTokens: 1000,
    });
  });

  it("writes canonical byUser keys and the proportional split with an _unattributed residual", () => {
    const sonnet = item?.models["claude-sonnet"];
    expect(Object.keys(sonnet?.byUser ?? {}).sort()).toEqual([
      "_unattributed",
      "alice@example.com",
    ]);
    expect(sonnet?.byUser["alice@example.com"]).toMatchObject({
      cost: 5,
      costEstimated: true,
    });
    expect(sonnet?.byService._untagged?.costEstimated).toBe(true);
  });
});

describe("buildRollups - cost is the sum of the stored rounded entries (T-CL5; Lambda Collector Flow step 5)", () => {
  const rows = [
    line("USE1-ClaudeSonnet-input-tokens", 0.1000004),
    line("USE1-ClaudeHaiku-input-tokens", 0.2000004),
    line("USE1-ClaudeOpus-input-tokens", 0.3000004),
    line("APS2-Mystery-input-tokens", 0.4000004),
    line("APS2-Guardrail-ContentPolicy-Units", 0.5000004),
  ];
  const { items } = run({ costLines: rows });
  const item = items[0];

  it("rounds each stored model and non-model entry to 6 decimals", () => {
    expect(item?.models["claude-sonnet"]?.cost).toBe(0.1);
    expect(item?.models.other?.cost).toBe(0.4);
    expect(item?.nonModel?.guardrails?.cost).toBe(0.5);
  });

  it("sets the rollup cost to the sum of those stored values, not a separately rounded total", () => {
    const stored =
      Object.values(item?.models ?? {}).reduce((t, m) => t + (m.cost ?? 0), 0) +
      Object.values(item?.nonModel ?? {}).reduce((t, n) => t + n.cost, 0);
    expect(Math.abs((item?.cost ?? 0) - stored)).toBeLessThanOrEqual(1e-6);
    expect(DailyRollupItemSchema.safeParse(item).success).toBe(true);
  });
});

describe("buildRollups - non-model charges (Non-Model Charges, Rules 3, 5 and 8)", () => {
  it("keeps non-model cost out of models and token totals, unsplit, with costEstimated false", () => {
    const { items } = run({
      costLines: [
        line("APS2-Guardrail-ContentPolicy-Units", 0.5, {
          unit: "Text Units",
          quantity: 20,
        }),
      ],
    });
    const item = items[0];
    expect(item?.models).toEqual({});
    expect(item).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
    });
    expect(item?.nonModel?.guardrails).toMatchObject({
      cost: 0.5,
      costEstimated: false,
      usageQuantity: 20,
      usageUnit: "Text Units",
    });
    expect(item?.cost).toBe(0.5);
  });

  it("leaves nonModel absent on today's rollup until Cost Explorer reports it", () => {
    const { items } = run({
      cloudWatch: [
        usage(REG_A, TODAY, { "claude-sonnet": counts(1_000_000, 0) }),
      ],
      hourly: [
        {
          accountId: REG_A,
          modelKey: "claude-sonnet",
          modelId: SONNET,
          hour: `${TODAY}T08:00:00Z`,
          inputTokens: 1_000_000,
          outputTokens: 0,
        },
      ],
    });
    expect(items[0]?.nonModel).toBeUndefined();
  });

  it("puts the raw usage types of an unmapped model in rawModelIds on other", () => {
    const { items } = run({
      costLines: [line("APS2-Mystery-input-tokens", 1)],
      cloudWatch: [usage(REG_A, YESTERDAY, { other: counts(10, 0) })],
    });
    expect(items[0]?.models.other?.rawModelIds).toEqual([
      "APS2-Mystery-input-tokens",
    ]);
  });
});

describe("buildRollups - today (Today's cost fallback; Two-Day Refresh Strategy; T-CL10)", () => {
  const todayInput = {
    cloudWatch: [
      usage(REG_A, TODAY, { "claude-sonnet": counts(1_000_000, 0, 2) }),
    ],
    hourly: [
      {
        accountId: REG_A,
        modelKey: "claude-sonnet" as const,
        modelId: SONNET,
        hour: `${TODAY}T08:00:00Z`,
        inputTokens: 1_000_000,
        outputTokens: 0,
      },
    ],
  };

  it("writes today token-priced, not finalised, and yesterday finalised from Cost Explorer", () => {
    const { items } = run({
      ...todayInput,
      costLines: [line("USE1-ClaudeSonnet-input-tokens", 7)],
    });
    const yesterday = items.find((i) => i.date === YESTERDAY);
    const today = items.find((i) => i.date === TODAY);
    expect(yesterday).toMatchObject({ costFinalized: true, cost: 7 });
    expect(today).toMatchObject({ costFinalized: false, cost: 3 });
    expect(today?.models["claude-sonnet"]).toMatchObject({
      costEstimated: true,
      priceEffectiveFrom: ["2026-01-01T00:00:00Z"],
    });
  });

  it("writes a priceMissing model without cost, excludes it from the rollup cost and still validates (Data Model - Price fields in the schema)", () => {
    const { items } = run({ ...todayInput, prices: [] });
    const model = items[0]?.models["claude-sonnet"];
    expect(model).not.toHaveProperty("cost");
    expect(model).toMatchObject({ priceMissing: true, inputTokens: 1_000_000 });
    expect(items[0]?.cost).toBe(0);
    expect(DailyRollupItemSchema.safeParse(items[0]).success).toBe(true);
  });

  it("splits the UTC days around midnight: 23:59:59Z keeps the day open, 00:00:00Z finalises it", () => {
    const rows = [line("USE1-ClaudeSonnet-input-tokens", 1)];
    const before = run({
      costLines: rows,
      now: new Date("2026-11-30T23:59:59.000Z"),
    }).items[0];
    const after = run({
      costLines: rows,
      now: new Date("2026-12-01T00:00:00.000Z"),
    }).items[0];
    expect(before?.costFinalized).toBe(false);
    expect(after?.costFinalized).toBe(true);
  });
});

describe("buildRollups - which accounts get a rollup (T-CL9; Lambda Collector Flow step 1; Non-Model Charges, Rule 5)", () => {
  it("writes an idle recurring-only account with empty models and zero totals", () => {
    const { items } = run({
      costLines: [
        line("APS2-ProvisionedThroughput-ModelUnitHours", 40, {
          accountId: REG_B,
        }),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      accountId: REG_B,
      models: {},
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
      cost: 40,
    });
    expect(items[0]?.nonModel?.["provisioned-throughput"]?.recurring).toBe(
      true,
    );
  });

  it("skips a registered account with no data for the day", () => {
    const { items } = run({ costLines: SONNET_ROWS });
    expect(items.map((i) => i.accountId)).toEqual([REG_A]);
  });

  it("writes nothing when there is no data at all", () => {
    expect(run().items).toEqual([]);
  });

  it("ignores an unregistered account's cost and usage", () => {
    const { items } = run({
      costLines: [
        line("USE1-ClaudeSonnet-input-tokens", 5, { accountId: UNREGISTERED }),
      ],
      cloudWatch: [
        usage(UNREGISTERED, YESTERDAY, { "claude-sonnet": counts(10, 10) }),
      ],
    });
    expect(items).toEqual([]);
  });

  // System Architecture - Two-Day Refresh Strategy, "Measured": yesterday's
  // model with tokens and no Cost Explorer row has no cost, is priceMissing,
  // and the day is not finalised.
  it("writes an account with CloudWatch usage and no Cost Explorer rows on yesterday: no cost, priceMissing, not finalised", () => {
    const { items } = run({
      cloudWatch: [
        usage(REG_A, YESTERDAY, { "claude-sonnet": counts(10, 10) }),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.models["claude-sonnet"]).toMatchObject({
      costEstimated: true,
      priceMissing: true,
    });
    expect(items[0]?.models["claude-sonnet"]).not.toHaveProperty("cost");
    expect(items[0]?.costFinalized).toBe(false);
  });

  it("writes no rollup for a day whose only Cost Explorer row was dropped as negative, and returns the warning", () => {
    const { items, warnings } = run({
      costLines: [line("APS2-Guardrail-ContentPolicy-Units", -2)],
    });
    expect(items).toEqual([]);
    expect(warnings).toContainEqual({
      usageType: "APS2-Guardrail-ContentPolicy-Units",
      accountId: REG_A,
      reason: "negative-amount",
    });
  });

  it("writes one item per account and day that has data", () => {
    const { items } = run({
      costLines: [
        line("USE1-ClaudeSonnet-input-tokens", 1),
        line("USE1-ClaudeSonnet-input-tokens", 2, { date: TODAY }),
        line("USE1-ClaudeSonnet-input-tokens", 3, { accountId: REG_B }),
      ],
    });
    expect(items.map((i) => `${i.accountId}/${i.date}`).sort()).toEqual([
      `${REG_B}/${YESTERDAY}`,
      `${REG_A}/${YESTERDAY}`,
      `${REG_A}/${TODAY}`,
    ]);
  });
});
