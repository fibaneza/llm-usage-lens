import { describe, expect, it } from "vitest";

import type { ModelUsage } from "../ports";
import { splitModelCost } from "./split";

// System Architecture - Per-User and Per-Service Cost Estimation (denominator
// is the CloudWatch model total, costEstimated true) and Proposed collector
// amendments (audit A2) item 3 (_unattributed for a zero denominator and for
// the residual; distinct from _untagged). Rule 20.14 (canonical byUser keys).
const tokens = (
  inputTokens: number,
  outputTokens: number,
  invocations = 1,
) => ({
  inputTokens,
  outputTokens,
  invocations,
});

function usage(
  total: ReturnType<typeof tokens>,
  byUser: ModelUsage["byUser"] = {},
  byService: ModelUsage["byService"] = {},
): ModelUsage {
  return { ...total, byUser, byService };
}

const sumCost = (map: Record<string, { cost: number }>) =>
  Object.values(map).reduce((total, entry) => total + entry.cost, 0);

describe("splitModelCost - proportional split (T-CL8)", () => {
  const u = usage(
    tokens(600, 400, 10),
    {
      "alice@example.com": tokens(300, 200, 4),
      "bob@example.com": tokens(150, 100, 2),
    },
    { "payments-api": tokens(450, 300, 5) },
  );

  it("gives each entity (its input + output tokens / CloudWatch model tokens) x the model cost", () => {
    const { byUser } = splitModelCost({ modelCost: 8, usage: u });
    expect(byUser["alice@example.com"]?.cost).toBeCloseTo(4, 6);
    expect(byUser["bob@example.com"]?.cost).toBeCloseTo(2, 6);
  });

  it("splits services the same way", () => {
    const { byService } = splitModelCost({ modelCost: 8, usage: u });
    expect(byService["payments-api"]?.cost).toBeCloseTo(6, 6);
  });

  it("keeps CloudTrail tokens and invocations exact and marks every cost estimated", () => {
    const { byUser, byService } = splitModelCost({ modelCost: 8, usage: u });
    expect(byUser["alice@example.com"]).toMatchObject({
      inputTokens: 300,
      outputTokens: 200,
      invocations: 4,
      costEstimated: true,
    });
    expect(byService["payments-api"]?.costEstimated).toBe(true);
  });

  it("uses the CloudWatch total as the denominator, not the CloudTrail sum", () => {
    const small = usage(tokens(900, 100), {
      "alice@example.com": tokens(50, 50),
    });
    const { byUser } = splitModelCost({ modelCost: 10, usage: small });
    expect(byUser["alice@example.com"]?.cost).toBeCloseTo(1, 6);
  });

  it("puts the unattributed residual under _unattributed with zero tokens and invocations", () => {
    const { byUser, byService } = splitModelCost({ modelCost: 8, usage: u });
    expect(byUser._unattributed).toEqual({
      cost: 2,
      costEstimated: true,
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
    });
    expect(byService._unattributed?.cost).toBeCloseTo(2, 6);
  });

  it("writes no _unattributed entry when attribution accounts for the whole model", () => {
    const full = usage(
      tokens(100, 100),
      { "alice@example.com": tokens(100, 100) },
      { "payments-api": tokens(100, 100) },
    );
    const { byUser, byService } = splitModelCost({ modelCost: 5, usage: full });
    expect(byUser).not.toHaveProperty("_unattributed");
    expect(byService).not.toHaveProperty("_unattributed");
  });

  it("makes each attribution map sum to the model cost within 1e-6 after rounding", () => {
    const thirds = usage(
      tokens(300, 0, 3),
      {
        "a@example.com": tokens(100, 0),
        "b@example.com": tokens(100, 0),
        "c@example.com": tokens(50, 0),
      },
      { x: tokens(100, 0), y: tokens(100, 0), z: tokens(20, 0) },
    );
    const { byUser, byService } = splitModelCost({
      modelCost: 1,
      usage: thirds,
    });
    expect(Math.abs(sumCost(byUser) - 1)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(sumCost(byService) - 1)).toBeLessThanOrEqual(1e-6);
  });

  it("rounds every stored cost to 6 decimals", () => {
    const thirds = usage(tokens(300, 0), { "a@example.com": tokens(100, 0) });
    const { byUser } = splitModelCost({ modelCost: 1, usage: thirds });
    const cost = byUser["a@example.com"]?.cost ?? Number.NaN;
    expect(cost).toBe(Number(cost.toFixed(6)));
  });

  it("never writes a negative cost when CloudTrail tokens exceed the CloudWatch total", () => {
    const over = usage(tokens(100, 0), { "a@example.com": tokens(150, 0) });
    const { byUser } = splitModelCost({ modelCost: 3, usage: over });
    for (const entry of Object.values(byUser)) {
      expect(entry.cost).toBeGreaterThanOrEqual(0);
    }
  });

  it("splits _untagged like any service and keeps it distinct from _unattributed", () => {
    const tagged = usage(
      tokens(1000, 0),
      {},
      { _untagged: tokens(250, 0), "payments-api": tokens(250, 0) },
    );
    const { byService } = splitModelCost({ modelCost: 10, usage: tagged });
    expect(byService._untagged?.cost).toBeCloseTo(2.5, 6);
    expect(byService["payments-api"]?.cost).toBeCloseTo(2.5, 6);
    expect(byService._unattributed?.cost).toBeCloseTo(5, 6);
  });
});

describe("splitModelCost - zero denominator (audit A2 item 3; T-CL8)", () => {
  it("attributes the whole model cost to _unattributed in both maps and never divides by zero", () => {
    const { byUser, byService } = splitModelCost({
      modelCost: 4.5,
      usage: usage(tokens(0, 0, 0)),
    });
    const expected = {
      cost: 4.5,
      costEstimated: true,
      inputTokens: 0,
      outputTokens: 0,
      invocations: 0,
    };
    expect(byUser).toEqual({ _unattributed: expected });
    expect(byService).toEqual({ _unattributed: expected });
  });

  it("writes nothing when the cost is also zero", () => {
    const { byUser, byService } = splitModelCost({
      modelCost: 0,
      usage: usage(tokens(0, 0, 0)),
    });
    expect(byUser).toEqual({});
    expect(byService).toEqual({});
  });

  it("splits a zero cost over real tokens into zero-cost entries without _unattributed", () => {
    const { byUser } = splitModelCost({
      modelCost: 0,
      usage: usage(tokens(100, 0), { "a@example.com": tokens(100, 0) }),
    });
    expect(byUser["a@example.com"]?.cost).toBe(0);
    expect(byUser).not.toHaveProperty("_unattributed");
  });
});

describe("splitModelCost - canonical byUser keys (Rule 20.14; Access Control - Canonical usage identity; T-CL11)", () => {
  const u = usage(tokens(1000, 0, 10), {
    "AWSReservedSSO_Dev_abc/John.Doe@Example.com": tokens(100, 0, 1),
    "john.doe@example.com": tokens(200, 0, 2),
    "ci-batch-role": tokens(100, 0, 1),
  });

  it("folds raw identities to the lower-cased email, summing tokens, invocations and cost", () => {
    const { byUser } = splitModelCost({ modelCost: 10, usage: u });
    expect(byUser["john.doe@example.com"]).toMatchObject({
      inputTokens: 300,
      invocations: 3,
      costEstimated: true,
    });
    expect(byUser["john.doe@example.com"]?.cost).toBeCloseTo(3, 6);
    expect(Object.keys(byUser)).not.toContain(
      "AWSReservedSSO_Dev_abc/John.Doe@Example.com",
    );
  });

  it("keeps a non-email identity under its raw key", () => {
    const { byUser } = splitModelCost({ modelCost: 10, usage: u });
    expect(byUser["ci-batch-role"]?.cost).toBeCloseTo(1, 6);
  });

  it("leaves service keys as recorded", () => {
    const { byService } = splitModelCost({
      modelCost: 1,
      usage: usage(tokens(10, 0), {}, { "Payments-API": tokens(10, 0) }),
    });
    expect(Object.keys(byService)).toEqual(["Payments-API"]);
  });
});

// System Architecture, Per-User and Per-Service Cost
// Estimation; Lambda Collector Flow step 5 (stored values are 6-decimal
// roundings, and the shares of one model must add back to its cost): largest
// remainder on the 6-decimal grid, so no rounding drift is left over.
describe("splitModelCost - shares sum exactly to the model cost", () => {
  const micros = (map: Record<string, { cost: number }>) =>
    Object.values(map).map((entry) => Math.round(entry.cost * 1e6));
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

  it("splits 0.1 three ways over three equal users and services without drift and without an _unattributed entry", () => {
    // Naive rounding gives 3 x 0.033333 = 0.099999 and a 0.000001 residual.
    const u = usage(
      tokens(3, 0, 3),
      {
        "a@example.com": tokens(1, 0),
        "b@example.com": tokens(1, 0),
        "c@example.com": tokens(1, 0),
      },
      { alpha: tokens(1, 0), beta: tokens(1, 0), gamma: tokens(1, 0) },
    );
    const { byUser, byService } = splitModelCost({ modelCost: 0.1, usage: u });
    for (const shares of [byUser, byService]) {
      expect(Object.keys(shares)).not.toContain("_unattributed");
      expect(total(micros(shares))).toBe(100_000);
      for (const micro of micros(shares)) {
        expect([33_333, 33_334]).toContain(micro);
      }
    }
  });

  it("includes the _unattributed residual in the exact sum and keeps every share within one micro-dollar of its ideal", () => {
    const u = usage(
      tokens(7, 0, 7),
      {
        "a@example.com": tokens(2, 0),
        "b@example.com": tokens(2, 0),
        "c@example.com": tokens(2, 0),
      },
      { alpha: tokens(2, 0), beta: tokens(2, 0), gamma: tokens(2, 0) },
    );
    const { byUser, byService } = splitModelCost({ modelCost: 0.1, usage: u });
    for (const shares of [byUser, byService]) {
      expect(total(micros(shares))).toBe(100_000);
      expect(shares._unattributed).toMatchObject({
        inputTokens: 0,
        outputTokens: 0,
        invocations: 0,
        costEstimated: true,
      });
      const ideal = 100_000 * (2 / 7);
      for (const [key, entry] of Object.entries(shares)) {
        if (key === "_unattributed") continue;
        expect(Math.abs(entry.cost * 1e6 - ideal)).toBeLessThan(1);
      }
      expect(
        Math.abs((shares._unattributed?.cost ?? 0) * 1e6 - 100_000 / 7),
      ).toBeLessThan(1);
    }
  });
});
