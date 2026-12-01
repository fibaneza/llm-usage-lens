import {
  DailyRollupItemSchema,
  accountPk,
  dailySk,
  datePk,
} from "@llm-usage-lens/shared";
import type {
  AccountMeta,
  BedrockPriceEntry,
  DailyRollupItem,
  ModelKey,
  NonModelCharge,
} from "@llm-usage-lens/shared";

import type { AccountDayUsage, CostLine } from "../ports";
import { buildAccountDayCosts } from "./cost";
import type { AccountDayCost, CostWarning } from "./cost";
import type { HourlyTokens } from "./fallback";
import { mergeAccountDay } from "./merge";
import { round6 } from "./round";
import { splitModelCost } from "./split";

// Source: docs/specs/2026-05-15-system-architecture.md — Lambda Collector Flow
// steps 1, 5 and 6; Collector code layout (Writes); Data Model — DailyRollup,
// Non-Model Charges.
export type BuildRollupsInput = {
  accounts: readonly AccountMeta[];
  costLines: readonly CostLine[];
  cloudWatch: readonly AccountDayUsage[];
  cloudTrail: readonly AccountDayUsage[];
  hourly: readonly HourlyTokens[];
  prices: readonly BedrockPriceEntry[];
  now: Date;
  retentionDays: number;
};

type Models = DailyRollupItem["models"];

const dayKey = (accountId: string, date: string) => `${accountId}\u0000${date}`;

function roundCharge(charge: NonModelCharge): NonModelCharge {
  return { ...charge, cost: round6(charge.cost) };
}

export function buildRollups(input: BuildRollupsInput): {
  items: DailyRollupItem[];
  warnings: CostWarning[];
} {
  const registry = new Map(input.accounts.map((a) => [a.accountId, a]));

  // Only registered accounts receive rollups (Lambda Collector Flow step 1).
  const { costs, warnings } = buildAccountDayCosts(
    input.costLines.filter((line) => registry.has(line.accountId)),
  );
  const costByDay = new Map<string, AccountDayCost>(
    costs.map((c) => [dayKey(c.accountId, c.date), c]),
  );
  const cloudWatchByDay = new Map(
    input.cloudWatch
      .filter((u) => registry.has(u.accountId))
      .map((u) => [dayKey(u.accountId, u.date), u]),
  );
  const cloudTrailByDay = new Map(
    input.cloudTrail.map((u) => [dayKey(u.accountId, u.date), u]),
  );

  // Data = a surviving Cost Explorer row or any CloudWatch model usage.
  const days = new Map<string, { accountId: string; date: string }>();
  for (const c of costs) {
    days.set(dayKey(c.accountId, c.date), c);
  }
  for (const u of cloudWatchByDay.values()) {
    if (Object.keys(u.models).length > 0) {
      days.set(dayKey(u.accountId, u.date), u);
    }
  }

  const lastUpdatedAt = input.now.toISOString();
  const expiresAt =
    Math.floor(input.now.getTime() / 1000) + input.retentionDays * 86400;

  const items: DailyRollupItem[] = [];
  const ordered = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [key, { accountId, date }] of ordered) {
    const account = registry.get(accountId);
    if (!account) continue;

    const merged = mergeAccountDay({
      accountId,
      date,
      now: input.now,
      cost: costByDay.get(key),
      cloudWatch: cloudWatchByDay.get(key),
      cloudTrail: cloudTrailByDay.get(key),
      hourly: input.hourly,
      prices: input.prices,
    });

    const models: Models = {};
    let cost = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let invocations = 0;
    for (const [modelKey, model] of Object.entries(merged.models) as [
      ModelKey,
      NonNullable<(typeof merged.models)[ModelKey]>,
    ][]) {
      const stored = model.cost === undefined ? undefined : round6(model.cost);
      // No rule for attributing a priceMissing model: the maps stay empty.
      const split =
        stored === undefined
          ? { byUser: {}, byService: {} }
          : splitModelCost({ modelCost: stored, usage: model.usage });
      models[modelKey] = {
        ...(stored === undefined ? {} : { cost: stored }),
        inputTokens: model.usage.inputTokens,
        outputTokens: model.usage.outputTokens,
        invocations: model.usage.invocations,
        costEstimated: model.costEstimated,
        ...(model.rawModelIds ? { rawModelIds: model.rawModelIds } : {}),
        ...(model.priceEffectiveFrom
          ? { priceEffectiveFrom: model.priceEffectiveFrom }
          : {}),
        ...(model.priceMissing ? { priceMissing: true } : {}),
        byUser: split.byUser,
        byService: split.byService,
      };
      cost += stored ?? 0;
      inputTokens += model.usage.inputTokens;
      outputTokens += model.usage.outputTokens;
      invocations += model.usage.invocations;
    }

    const nonModel = Object.fromEntries(
      Object.entries(merged.nonModel).map(([category, charge]) => [
        category,
        roundCharge(charge),
      ]),
    ) as NonNullable<DailyRollupItem["nonModel"]>;
    for (const charge of Object.values(nonModel)) cost += charge.cost;

    items.push(
      DailyRollupItemSchema.parse({
        PK: accountPk(accountId),
        SK: dailySk(date),
        gsi1pk: datePk(date),
        gsi1sk: accountPk(accountId),
        date,
        accountId,
        departmentId: account.departmentId,
        departmentName: account.departmentName,
        teamId: account.teamId,
        teamName: account.teamName,
        cost,
        costFinalized: merged.costFinalized,
        inputTokens,
        outputTokens,
        invocations,
        models,
        ...(Object.keys(nonModel).length > 0 ? { nonModel } : {}),
        lastUpdatedAt,
        expiresAt,
      }),
    );
  }

  return { items, warnings };
}
