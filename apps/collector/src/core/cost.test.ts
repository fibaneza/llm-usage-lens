import { describe, expect, it } from "vitest";

import type { CostLine } from "../ports";
import { buildAccountDayCosts } from "./cost";

// System Architecture - Lambda Collector Flow step 2 and Cost Explorer
// USAGE_TYPE classification (T-CL4: rows -> model / non-model / unclassified,
// a negative amount dropped with a warning; T-CL12: units and the recurring
// flag). Data Model - Non-Model Charges, Rules 2-4 and 7.
const A = "123456789012";
const B = "111122223333";
const D1 = "2026-11-30";
const D2 = "2026-12-01";

function line(overrides: Partial<CostLine> & { usageType: string }): CostLine {
  return {
    accountId: A,
    date: D1,
    service: "Amazon Bedrock",
    unit: "USD",
    amount: 1,
    quantity: 1,
    ...overrides,
  };
}

function one(lines: CostLine[], accountId = A, date = D1) {
  const { costs } = buildAccountDayCosts(lines);
  return costs.find((c) => c.accountId === accountId && c.date === date);
}

describe("buildAccountDayCosts - classification (T-CL4)", () => {
  it("folds the rows of one model into one entry with the summed cost", () => {
    const day = one([
      line({ usageType: "USE1-ClaudeSonnet-input-tokens", amount: 1.5 }),
      line({ usageType: "USE1-ClaudeSonnet-output-tokens", amount: 2.25 }),
      line({ usageType: "USE1-ClaudeHaiku-input-tokens", amount: 0.5 }),
    ]);
    expect(day?.models["claude-sonnet"]?.cost).toBeCloseTo(3.75, 9);
    expect(day?.models["claude-haiku"]?.cost).toBeCloseTo(0.5, 9);
    expect(day?.nonModel).toEqual({});
  });

  it("files an unmapped model's token usage under other and keeps the raw usage type", () => {
    const day = one([
      line({ usageType: "APS2-Mystery-input-tokens", amount: 2 }),
    ]);
    expect(day?.models.other?.cost).toBe(2);
    expect(day?.models.other?.rawUsageTypes).toEqual([
      "APS2-Mystery-input-tokens",
    ]);
  });

  it("files a non-model usage type under its category, never as model cost, even when it names a model", () => {
    const day = one([
      line({
        usageType: "APS2-ProvisionedThroughput-ModelUnitHours-ClaudeSonnet",
        amount: 40,
      }),
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: 0.3 }),
    ]);
    expect(day?.models).toEqual({});
    expect(day?.nonModel["provisioned-throughput"]?.cost).toBe(40);
    expect(day?.nonModel.guardrails?.cost).toBeCloseTo(0.3, 9);
    expect(day?.nonModel["provisioned-throughput"]?.rawUsageTypes).toEqual([
      "APS2-ProvisionedThroughput-ModelUnitHours-ClaudeSonnet",
    ]);
  });

  it("files an uninterpretable usage type under nonModel.unclassified with the raw string", () => {
    const day = one([line({ usageType: "APS2-Mystery-Thing", amount: 0.7 })]);
    expect(day?.models).toEqual({});
    expect(day?.nonModel.unclassified?.cost).toBeCloseTo(0.7, 9);
    expect(day?.nonModel.unclassified?.rawUsageTypes).toEqual([
      "APS2-Mystery-Thing",
    ]);
  });

  it("keeps one entry per account and day", () => {
    const lines = [
      line({ usageType: "USE1-ClaudeSonnet-input-tokens", amount: 1 }),
      line({
        usageType: "USE1-ClaudeSonnet-input-tokens",
        amount: 2,
        date: D2,
      }),
      line({
        usageType: "USE1-ClaudeSonnet-input-tokens",
        amount: 4,
        accountId: B,
      }),
    ];
    expect(buildAccountDayCosts(lines).costs).toHaveLength(3);
    expect(one(lines, B)?.models["claude-sonnet"]?.cost).toBe(4);
    expect(one(lines, A, D2)?.models["claude-sonnet"]?.cost).toBe(2);
  });

  it("records a real zero-cost row as cost 0, not as absent (Non-Model Charges, Rule 4)", () => {
    const day = one([
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: 0 }),
    ]);
    expect(day?.nonModel.guardrails?.cost).toBe(0);
  });

  it("lists each raw usage type once when a row repeats", () => {
    const day = one([
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: 1 }),
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: 1 }),
    ]);
    expect(day?.nonModel.guardrails?.cost).toBe(2);
    expect(day?.nonModel.guardrails?.rawUsageTypes).toEqual([
      "APS2-Guardrail-ContentPolicy-Units",
    ]);
  });
});

describe("buildAccountDayCosts - negative amounts and warnings (T-CL4; Collector code layout - Negative amounts)", () => {
  it("drops a negative row, keeps the rest and warns with the usage type and account id", () => {
    const { costs, warnings } = buildAccountDayCosts([
      line({ usageType: "USE1-ClaudeSonnet-input-tokens", amount: 3 }),
      line({ usageType: "USE1-ClaudeSonnet-output-tokens", amount: -1 }),
    ]);
    expect(costs[0]?.models["claude-sonnet"]?.cost).toBe(3);
    expect(warnings).toContainEqual({
      usageType: "USE1-ClaudeSonnet-output-tokens",
      accountId: A,
      reason: "negative-amount",
    });
  });

  it("leaves no entry for an account-day whose only row is negative", () => {
    const { costs, warnings } = buildAccountDayCosts([
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: -0.01 }),
    ]);
    expect(costs).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it("does not let a dropped negative row add its usage type to rawUsageTypes", () => {
    const day = one([
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units", amount: 1 }),
      line({ usageType: "APS2-Guardrail-ImageContent-Units", amount: -1 }),
    ]);
    expect(day?.nonModel.guardrails?.rawUsageTypes).toEqual([
      "APS2-Guardrail-ContentPolicy-Units",
    ]);
  });

  it("warns for each usage type that lands in unclassified or models.other (USAGE_TYPE classification - Observability)", () => {
    const { warnings } = buildAccountDayCosts([
      line({ usageType: "APS2-Mystery-Thing" }),
      line({ usageType: "APS2-Mystery-input-tokens", accountId: B }),
    ]);
    expect(warnings).toContainEqual({
      usageType: "APS2-Mystery-Thing",
      accountId: A,
      reason: "unclassified",
    });
    expect(warnings).toContainEqual({
      usageType: "APS2-Mystery-input-tokens",
      accountId: B,
      reason: "other-model",
    });
  });

  it("raises no warning for a classified row", () => {
    const { warnings } = buildAccountDayCosts([
      line({ usageType: "USE1-ClaudeSonnet-input-tokens" }),
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units" }),
    ]);
    expect(warnings).toEqual([]);
  });
});

describe("buildAccountDayCosts - non-model flags (T-CL12; USAGE_TYPE classification - Recurring flag, Units)", () => {
  it.each([
    [
      "provisioned-throughput",
      "APS2-ProvisionedThroughput-ModelUnitHours",
      true,
    ],
    ["custom-model-storage", "APS2-CustomModel-Storage-Month", true],
    ["custom-model-import", "APS2-CustomModelUnit-Minutes", true],
    ["guardrails", "APS2-Guardrail-ContentPolicy-Units", false],
    ["flows", "APS2-NodeTransition", false],
    ["model-evaluation", "APS2-ModelEvaluation-Tokens", false],
  ] as const)("%s recurring is %s", (category, usageType, recurring) => {
    const day = one([line({ usageType })]);
    expect(day?.nonModel[category]?.recurring).toBe(recurring);
    expect(day?.nonModel[category]?.costEstimated).toBe(false);
  });

  it("marks knowledge-bases recurring only when a folded usage type contains Storage", () => {
    const retrievalOnly = one([
      line({ usageType: "APS2-KnowledgeBase-Retrieve-Requests" }),
    ]);
    const storage = one([
      line({ usageType: "APS2-KnowledgeBase-Storage-GB-Month" }),
    ]);
    const mixed = one([
      line({ usageType: "APS2-KnowledgeBase-Retrieve-Requests" }),
      line({ usageType: "APS2-KnowledgeBase-Storage-GB-Month" }),
    ]);
    expect(retrievalOnly?.nonModel["knowledge-bases"]?.recurring).toBe(false);
    expect(storage?.nonModel["knowledge-bases"]?.recurring).toBe(true);
    expect(mixed?.nonModel["knowledge-bases"]?.recurring).toBe(true);
  });

  it("sums the quantity and sets the unit when every folded usage type reports the same unit", () => {
    const day = one([
      line({
        usageType: "APS2-Guardrail-ContentPolicy-Units",
        unit: "Text Units",
        quantity: 10,
      }),
      line({
        usageType: "APS2-Guardrail-DeniedTopic-Units",
        unit: "Text Units",
        quantity: 2.5,
      }),
    ]);
    expect(day?.nonModel.guardrails?.usageQuantity).toBeCloseTo(12.5, 9);
    expect(day?.nonModel.guardrails?.usageUnit).toBe("Text Units");
  });

  it("omits both quantity and unit when the folded usage types report different units", () => {
    const day = one([
      line({
        usageType: "APS2-Guardrail-ContentPolicy-Units",
        unit: "Text Units",
        quantity: 10,
      }),
      line({
        usageType: "APS2-Guardrail-ImageContent-Units",
        unit: "Images",
        quantity: 3,
      }),
    ]);
    expect(day?.nonModel.guardrails).not.toHaveProperty("usageQuantity");
    expect(day?.nonModel.guardrails).not.toHaveProperty("usageUnit");
  });

  it("never sums quantities across categories", () => {
    const day = one([
      line({
        usageType: "APS2-Guardrail-ContentPolicy-Units",
        unit: "Text Units",
        quantity: 10,
      }),
      line({
        usageType: "APS2-ProvisionedThroughput-ModelUnitHours",
        unit: "Hrs",
        quantity: 24,
      }),
    ]);
    expect(day?.nonModel.guardrails?.usageQuantity).toBe(10);
    expect(day?.nonModel["provisioned-throughput"]?.usageQuantity).toBe(24);
  });

  it("carries no tokens, invocations or attribution on a non-model entry (Non-Model Charges, Rule 3)", () => {
    const day = one([
      line({ usageType: "APS2-Guardrail-ContentPolicy-Units" }),
    ]);
    const entry = day?.nonModel.guardrails ?? {};
    for (const field of [
      "inputTokens",
      "outputTokens",
      "invocations",
      "byUser",
      "byService",
    ]) {
      expect(entry).not.toHaveProperty(field);
    }
  });
});
