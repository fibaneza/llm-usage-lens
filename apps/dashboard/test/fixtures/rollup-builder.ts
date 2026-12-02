// Test-only builder for DatedDailyRollup fixtures with explicit per-model,
// per-user/service and non-model content. Not imported by production code.
import type {
  AttributionEntry,
  DatedDailyRollup,
  ModelKey,
  NonModelCategory,
} from "@llm-usage-lens/shared";

const acct = (n: number) => String(n).padStart(12, "0");

export type ModelSpec = {
  cost: number;
  inputTokens?: number;
  outputTokens?: number;
  invocations?: number;
  byUser?: Record<string, number>;
  byService?: Record<string, number>;
  // Price missing (design-system spec, unit PM1; data-model — "Price fields in
  // the schema"): the entry reads as cost 0 with priceMissing true, carries no
  // byUser/byService and adds nothing to the rollup cost. Pass cost 0.
  priceMissing?: boolean;
};

export type RollupSpec = {
  date: string;
  accountId?: string;
  departmentId?: string;
  departmentName?: string;
  teamId?: string;
  teamName?: string;
  models?: Partial<Record<ModelKey, ModelSpec>>;
  nonModel?: Partial<
    Record<NonModelCategory, { cost: number; recurring: boolean }>
  >;
};

const entry = (cost: number): AttributionEntry => ({
  cost,
  costEstimated: true,
  inputTokens: 100,
  outputTokens: 50,
  invocations: 1,
});

// expiresAt is always written (data-model spec — "TTL attribute `expiresAt`"),
// so the fixture type requires it; loadFixtures writes these via SeedRollup.
export function buildRollup(
  spec: RollupSpec,
): DatedDailyRollup & { expiresAt: number } {
  const models: DatedDailyRollup["models"] = {};
  let inputTokens = 0;
  let outputTokens = 0;
  let invocations = 0;
  let cost = 0;
  for (const [key, m] of Object.entries(spec.models ?? {}) as [
    ModelKey,
    ModelSpec,
  ][]) {
    const input = m.inputTokens ?? 1000;
    const output = m.outputTokens ?? 500;
    const calls = m.invocations ?? 2;
    if (m.priceMissing) {
      models[key] = {
        cost: 0,
        priceMissing: true,
        costEstimated: false,
        inputTokens: input,
        outputTokens: output,
        invocations: calls,
        byUser: {},
        byService: {},
      };
      inputTokens += input;
      outputTokens += output;
      invocations += calls;
      continue;
    }
    models[key] = {
      cost: m.cost,
      costEstimated: false,
      inputTokens: input,
      outputTokens: output,
      invocations: calls,
      byUser: Object.fromEntries(
        Object.entries(m.byUser ?? {}).map(([u, c]) => [u, entry(c)]),
      ),
      byService: Object.fromEntries(
        Object.entries(m.byService ?? {}).map(([s, c]) => [s, entry(c)]),
      ),
    };
    inputTokens += input;
    outputTokens += output;
    invocations += calls;
    cost += m.cost;
  }
  let nonModel: DatedDailyRollup["nonModel"];
  if (spec.nonModel) {
    nonModel = {};
    for (const [category, charge] of Object.entries(spec.nonModel) as [
      NonModelCategory,
      { cost: number; recurring: boolean },
    ][]) {
      nonModel[category] = {
        cost: charge.cost,
        costEstimated: false,
        recurring: charge.recurring,
        rawUsageTypes: ["USE1-Example"],
      };
      cost += charge.cost;
    }
  }
  return {
    date: spec.date,
    accountId: spec.accountId ?? acct(1),
    departmentId: spec.departmentId ?? "dept-engineering",
    departmentName: spec.departmentName ?? "Engineering",
    teamId: spec.teamId ?? "team-payments",
    teamName: spec.teamName ?? "Payments",
    cost,
    costFinalized: true,
    inputTokens,
    outputTokens,
    invocations,
    models,
    ...(nonModel ? { nonModel } : {}),
    lastUpdatedAt: `${spec.date}T13:00:00.000Z`,
    expiresAt: 1_900_000_000,
  };
}

// The stored form of a rollup: a priceMissing entry has no `cost` attribute
// (data-model spec — "Price fields in the schema"). Seed a flagged rollup with
// this, because the read form (cost 0) would store a plain zero-cost entry.
export function toStoredRollup(
  rollup: DatedDailyRollup & { expiresAt: number },
): DatedDailyRollup & { expiresAt: number } {
  const models: Record<string, unknown> = {};
  for (const [key, usage] of Object.entries(rollup.models)) {
    if (usage.priceMissing) {
      const stored: Record<string, unknown> = { ...usage };
      delete stored.cost;
      models[key] = stored;
    } else {
      models[key] = usage;
    }
  }
  return { ...rollup, models } as DatedDailyRollup & { expiresAt: number };
}
