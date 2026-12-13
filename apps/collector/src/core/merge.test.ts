import { BedrockPriceTableSchema } from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import type { AccountDayUsage, ModelUsage } from "../ports";
import type { AccountDayCost } from "./cost";
import type { HourlyTokens } from "./fallback";
import { mergeAccountDay } from "./merge";

// System Architecture - Three-source merge rules (T-CL6), Two-Day Refresh
// Strategy and Today's cost fallback (T-CL10: UTC days, yesterday finalised,
// today not). One case per row of the merge table. Test prices only.
const ACCOUNT = "123456789012";
const YESTERDAY = "2026-11-30";
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:30:00Z");
const SONNET = "anthropic.claude-sonnet-4-20250514-v1:0";
const HAIKU = "anthropic.claude-3-5-haiku-20241022-v1:0";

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

const counts = (
  inputTokens: number,
  outputTokens: number,
  invocations = 1,
) => ({
  inputTokens,
  outputTokens,
  invocations,
});

const modelUsage = (
  total: ReturnType<typeof counts>,
  byUser: ModelUsage["byUser"] = {},
  byService: ModelUsage["byService"] = {},
): ModelUsage => ({ ...total, byUser, byService });

const dayUsage = (
  date: string,
  models: AccountDayUsage["models"],
): AccountDayUsage => ({ accountId: ACCOUNT, date, models });

const dayCost = (
  date: string,
  parts: Partial<Pick<AccountDayCost, "models" | "nonModel">>,
): AccountDayCost => ({
  accountId: ACCOUNT,
  date,
  models: {},
  nonModel: {},
  ...parts,
});

const hourly = (
  modelKey: HourlyTokens["modelKey"],
  modelId: string,
  hour: string,
  inputTokens: number,
  outputTokens = 0,
): HourlyTokens => ({
  accountId: ACCOUNT,
  modelKey,
  modelId,
  hour,
  inputTokens,
  outputTokens,
});

function merge(
  date: string,
  parts: {
    cost?: AccountDayCost;
    cloudWatch?: AccountDayUsage;
    cloudTrail?: AccountDayUsage;
    hourly?: HourlyTokens[];
    now?: Date;
  },
) {
  return mergeAccountDay({
    accountId: ACCOUNT,
    date,
    now: parts.now ?? NOW,
    cost: parts.cost,
    cloudWatch: parts.cloudWatch,
    cloudTrail: parts.cloudTrail,
    hourly: parts.hourly ?? [],
    prices,
  });
}

const sonnetCost = (cost: number) => ({
  "claude-sonnet": {
    cost,
    rawUsageTypes: ["USE1-ClaudeSonnet-input-tokens"],
  },
});

describe("mergeAccountDay - yesterday (Three-source merge rules, row 1)", () => {
  const cw = dayUsage(YESTERDAY, {
    "claude-sonnet": modelUsage(counts(1000, 500, 3)),
  });

  it("takes the model cost from Cost Explorer, exact, and finalises the day", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(12.5) }),
      cloudWatch: cw,
    });
    expect(day.costFinalized).toBe(true);
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 12.5,
      costEstimated: false,
    });
    expect(day.models["claude-sonnet"]).not.toHaveProperty("priceMissing");
    expect(day.models["claude-sonnet"]).not.toHaveProperty(
      "priceEffectiveFrom",
    );
  });

  it("never token-prices yesterday, even with hourly tokens and a price in effect", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(12.5) }),
      cloudWatch: cw,
      hourly: [
        hourly("claude-sonnet", SONNET, `${YESTERDAY}T10:00:00Z`, 1_000_000),
      ],
    });
    expect(day.models["claude-sonnet"]?.cost).toBe(12.5);
  });

  it("never token-prices a model Cost Explorer has no row for on yesterday: its cost stays absent and priceMissing (Two-Day Refresh Strategy, Measured; amended by unit CL4)", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(12.5) }),
      cloudWatch: dayUsage(YESTERDAY, {
        "claude-sonnet": modelUsage(counts(1000, 500)),
        "claude-haiku": modelUsage(counts(1_000_000, 0)),
      }),
      hourly: [
        hourly("claude-haiku", SONNET, `${YESTERDAY}T10:00:00Z`, 1_000_000),
      ],
    });
    expect(day.models["claude-haiku"]).toMatchObject({
      costEstimated: true,
      priceMissing: true,
    });
    expect(day.models["claude-haiku"]).not.toHaveProperty("cost");
    expect(day.models["claude-haiku"]).not.toHaveProperty("priceEffectiveFrom");
  });

  it("keeps a model Cost Explorer billed but CloudWatch did not see, with zero tokens", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(4) }),
    });
    expect(day.models["claude-sonnet"]?.cost).toBe(4);
    expect(day.models["claude-sonnet"]?.usage).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
    });
  });

  it("passes the exact non-model map through, never token-priced", () => {
    const nonModel = {
      "provisioned-throughput": {
        cost: 40,
        costEstimated: false,
        recurring: true,
        rawUsageTypes: ["APS2-ProvisionedThroughput-ModelUnitHours"],
      },
    };
    const day = merge(YESTERDAY, { cost: dayCost(YESTERDAY, { nonModel }) });
    expect(day.nonModel).toEqual(nonModel);
    expect(day.models).toEqual({});
  });
});

describe("mergeAccountDay - today (Three-source merge rules, row 2; Today's cost fallback)", () => {
  const cw = dayUsage(TODAY, {
    "claude-sonnet": modelUsage(counts(1_000_000, 0, 2)),
  });
  const rows = [
    hourly("claude-sonnet", SONNET, `${TODAY}T08:00:00Z`, 1_000_000),
  ];

  it("uses Cost Explorer for a model that has rows, exact, but leaves the day not finalised", () => {
    const day = merge(TODAY, {
      cost: dayCost(TODAY, { models: sonnetCost(1.25) }),
      cloudWatch: cw,
      hourly: rows,
    });
    expect(day.costFinalized).toBe(false);
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 1.25,
      costEstimated: false,
    });
    expect(day.models["claude-sonnet"]).not.toHaveProperty(
      "priceEffectiveFrom",
    );
  });

  it("token-prices a model with no Cost Explorer row, estimated, with the effectiveFrom used", () => {
    const day = merge(TODAY, { cloudWatch: cw, hourly: rows });
    expect(day.costFinalized).toBe(false);
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 3,
      costEstimated: true,
      priceEffectiveFrom: ["2026-01-01T00:00:00Z"],
    });
  });

  it("token-prices a model whose Cost Explorer row is zero", () => {
    const day = merge(TODAY, {
      cost: dayCost(TODAY, { models: sonnetCost(0) }),
      cloudWatch: cw,
      hourly: rows,
    });
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 3,
      costEstimated: true,
    });
  });

  it("decides per model: one model from Cost Explorer, another from the fallback", () => {
    const day = merge(TODAY, {
      cost: dayCost(TODAY, {
        models: {
          "claude-haiku": {
            cost: 0.4,
            rawUsageTypes: ["USE1-ClaudeHaiku-input-tokens"],
          },
        },
      }),
      cloudWatch: dayUsage(TODAY, {
        "claude-sonnet": modelUsage(counts(1_000_000, 0)),
        "claude-haiku": modelUsage(counts(10, 0)),
      }),
      hourly: [
        ...rows,
        hourly("claude-haiku", HAIKU, `${TODAY}T08:00:00Z`, 10),
      ],
    });
    expect(day.models["claude-haiku"]).toMatchObject({
      cost: 0.4,
      costEstimated: false,
    });
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 3,
      costEstimated: true,
    });
  });

  it("does not let a non-model row suppress a model's fallback, and passes the non-model row through", () => {
    const nonModel = {
      "provisioned-throughput": {
        cost: 9,
        costEstimated: false,
        recurring: true,
        rawUsageTypes: [
          "APS2-ProvisionedThroughput-ModelUnitHours-ClaudeSonnet",
        ],
      },
    };
    const day = merge(TODAY, {
      cost: dayCost(TODAY, { nonModel }),
      cloudWatch: cw,
      hourly: rows,
    });
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 3,
      costEstimated: true,
    });
    expect(day.nonModel).toEqual(nonModel);
  });

  it("omits the non-model map entries until Cost Explorer reports them", () => {
    const day = merge(TODAY, { cloudWatch: cw, hourly: rows });
    expect(day.nonModel).toEqual({});
  });

  it("omits cost and sets priceMissing, never 0, when no price is in effect", () => {
    const day = merge(TODAY, {
      cloudWatch: dayUsage(TODAY, {
        "claude-haiku": modelUsage(counts(10, 0)),
      }),
      hourly: [hourly("claude-haiku", HAIKU, `${TODAY}T08:00:00Z`, 10)],
    });
    const haiku = day.models["claude-haiku"];
    expect(haiku).not.toHaveProperty("cost");
    expect(haiku).toMatchObject({ priceMissing: true, costEstimated: true });
    expect(haiku?.usage.inputTokens).toBe(10);
  });

  it("is priceMissing when the model has tokens but no hourly rows to price", () => {
    const day = merge(TODAY, { cloudWatch: cw });
    expect(day.models["claude-sonnet"]).not.toHaveProperty("cost");
    expect(day.models["claude-sonnet"]?.priceMissing).toBe(true);
  });
});

describe("mergeAccountDay - tokens and attribution sources (Three-source merge rules, rows 3-4)", () => {
  it("takes totals from CloudWatch and byUser / byService from CloudTrail, without rebalancing", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(5) }),
      cloudWatch: dayUsage(YESTERDAY, {
        "claude-sonnet": modelUsage(counts(1000, 400, 10)),
      }),
      cloudTrail: dayUsage(YESTERDAY, {
        "claude-sonnet": modelUsage(
          counts(1200, 300, 12),
          { "alice@example.com": counts(700, 100, 6) },
          { "payments-api": counts(700, 100, 6) },
        ),
      }),
    });
    expect(day.models["claude-sonnet"]?.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 400,
      invocations: 10,
      byUser: { "alice@example.com": counts(700, 100, 6) },
      byService: { "payments-api": counts(700, 100, 6) },
    });
  });

  it("keeps the raw usage types of an unmapped model as rawModelIds on other", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, {
        models: {
          other: { cost: 1, rawUsageTypes: ["APS2-Mystery-input-tokens"] },
        },
      }),
      cloudWatch: dayUsage(YESTERDAY, { other: modelUsage(counts(10, 0)) }),
    });
    expect(day.models.other?.rawModelIds).toEqual([
      "APS2-Mystery-input-tokens",
    ]);
  });
});

describe("mergeAccountDay - UTC days around midnight (T-CL10; Two-Day Refresh Strategy)", () => {
  const cost = (date: string) => dayCost(date, { models: sonnetCost(1) });

  it("finalises yesterday and not today just after UTC midnight", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    expect(
      merge("2026-11-30", { cost: cost("2026-11-30"), now }).costFinalized,
    ).toBe(true);
    expect(
      merge("2026-12-01", { cost: cost("2026-12-01"), now }).costFinalized,
    ).toBe(false);
  });

  it("still treats the day as today one millisecond before UTC midnight", () => {
    const now = new Date("2026-11-30T23:59:59.999Z");
    expect(
      merge("2026-11-30", { cost: cost("2026-11-30"), now }).costFinalized,
    ).toBe(false);
    expect(
      merge("2026-11-29", { cost: cost("2026-11-29"), now }).costFinalized,
    ).toBe(true);
  });

  it("buckets by UTC, not by the offset a timestamp is written in", () => {
    const now = new Date("2026-11-30T20:00:00-05:00");
    expect(
      merge("2026-11-30", { cost: cost("2026-11-30"), now }).costFinalized,
    ).toBe(true);
    expect(
      merge("2026-12-01", { cost: cost("2026-12-01"), now }).costFinalized,
    ).toBe(false);
  });

  it("finalises any earlier day too", () => {
    expect(
      merge("2026-11-01", { cost: cost("2026-11-01") }).costFinalized,
    ).toBe(true);
  });

  it("refuses a day after today", () => {
    expect(() => merge("2026-12-02", { cost: cost("2026-12-02") })).toThrow(
      RangeError,
    );
  });
});

// System Architecture - Two-Day Refresh Strategy, "Measured (unit CL4,
// 2026-12-13)": yesterday is costFinalized only when Cost Explorer has a row
// for every model with tokens that day, or once the day is two UTC days old.
describe("mergeAccountDay - finalised-day rule (Two-Day Refresh Strategy, Measured)", () => {
  const bothModels = (date: string) =>
    dayUsage(date, {
      "claude-sonnet": modelUsage(counts(1000, 500, 3)),
      "claude-haiku": modelUsage(counts(200, 100, 2)),
    });
  const bothCosts = (date: string) =>
    dayCost(date, {
      models: {
        ...sonnetCost(12.5),
        "claude-haiku": { cost: 1, rawUsageTypes: ["x-input-tokens"] },
      },
    });

  it("yesterday with a Cost Explorer row for every model with tokens is finalised", () => {
    const day = merge(YESTERDAY, {
      cost: bothCosts(YESTERDAY),
      cloudWatch: bothModels(YESTERDAY),
    });
    expect(day.costFinalized).toBe(true);
    expect(day.models["claude-haiku"]).toMatchObject({
      cost: 1,
      costEstimated: false,
    });
  });

  it("yesterday with no Cost Explorer row at all for a model with tokens is not finalised", () => {
    const day = merge(YESTERDAY, { cloudWatch: bothModels(YESTERDAY) });
    expect(day.costFinalized).toBe(false);
    for (const model of Object.values(day.models)) {
      expect(model).toMatchObject({ costEstimated: true, priceMissing: true });
      expect(model).not.toHaveProperty("cost");
    }
  });

  it("one model missing from Cost Explorer holds the whole day back; the model that has a row keeps its exact cost", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(12.5) }),
      cloudWatch: bothModels(YESTERDAY),
    });
    expect(day.costFinalized).toBe(false);
    expect(day.models["claude-sonnet"]).toMatchObject({
      cost: 12.5,
      costEstimated: false,
    });
  });

  it("a model with no tokens and no Cost Explorer row does not hold the day back", () => {
    const day = merge(YESTERDAY, {
      cost: dayCost(YESTERDAY, { models: sonnetCost(12.5) }),
      cloudWatch: dayUsage(YESTERDAY, {
        "claude-sonnet": modelUsage(counts(1000, 500, 3)),
        "claude-haiku": modelUsage(counts(0, 0, 0)),
      }),
    });
    expect(day.costFinalized).toBe(true);
  });

  it("a day two UTC days old is finalised with no Cost Explorer row, at an exact 0 (the lag is over)", () => {
    const day = merge("2026-11-29", {
      cloudWatch: bothModels("2026-11-29"),
    });
    expect(day.costFinalized).toBe(true);
    expect(day.models["claude-haiku"]).toMatchObject({
      cost: 0,
      costEstimated: false,
    });
  });

  it("boundary: 11-30 is yesterday at 00:00 UTC on 12-01 (not finalised) and two days old at 00:00 UTC on 12-02 (finalised)", () => {
    const parts = { cloudWatch: bothModels(YESTERDAY) };
    expect(
      merge(YESTERDAY, { ...parts, now: new Date("2026-12-01T00:00:00Z") })
        .costFinalized,
    ).toBe(false);
    expect(
      merge(YESTERDAY, { ...parts, now: new Date("2026-12-02T00:00:00Z") })
        .costFinalized,
    ).toBe(true);
  });

  it("today stays unfinalised whatever Cost Explorer holds (Today's cost fallback)", () => {
    const day = merge(TODAY, {
      cost: bothCosts(TODAY),
      cloudWatch: bothModels(TODAY),
    });
    expect(day.costFinalized).toBe(false);
  });
});
