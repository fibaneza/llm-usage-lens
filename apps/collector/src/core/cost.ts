import { classifyUsageType } from "@llm-usage-lens/shared";
import type {
  ModelKey,
  NonModelCategory,
  NonModelCharge,
} from "@llm-usage-lens/shared";

import type { CostLine } from "../ports";

// Source: docs/specs/2026-05-15-system-architecture.md — Lambda Collector Flow
// step 2, "Cost Explorer USAGE_TYPE classification" (Recurring flag, Units,
// Observability) and "Collector code layout" (Negative amounts). Costs are
// summed unrounded here; the rollup rounds the stored entries.
export type CostWarning = {
  usageType: string;
  accountId: string;
  reason: "negative-amount" | "unclassified" | "other-model";
};

export type AccountDayCost = {
  accountId: string;
  date: string;
  models: Partial<Record<ModelKey, { cost: number; rawUsageTypes: string[] }>>;
  nonModel: Partial<Record<NonModelCategory, NonModelCharge>>;
};

const ALWAYS_RECURRING: ReadonlySet<NonModelCategory> = new Set([
  "provisioned-throughput",
  "custom-model-storage",
  "custom-model-import",
]);

// Unverified marker (USAGE_TYPE classification — Recurring flag).
const KNOWLEDGE_BASE_STORAGE_MARKER = "Storage";

type NonModelAccumulator = {
  cost: number;
  quantity: number;
  units: Set<string>;
  rawUsageTypes: string[];
};

type DayAccumulator = {
  accountId: string;
  date: string;
  models: Map<ModelKey, { cost: number; rawUsageTypes: string[] }>;
  nonModel: Map<NonModelCategory, NonModelAccumulator>;
};

function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

function toCharge(
  category: NonModelCategory,
  acc: NonModelAccumulator,
): NonModelCharge {
  const recurring =
    ALWAYS_RECURRING.has(category) ||
    (category === "knowledge-bases" &&
      acc.rawUsageTypes.some((type) =>
        type.includes(KNOWLEDGE_BASE_STORAGE_MARKER),
      ));
  const [unit] = acc.units.size === 1 ? acc.units : [];
  return {
    cost: acc.cost,
    costEstimated: false,
    recurring,
    ...(unit === undefined
      ? {}
      : { usageQuantity: acc.quantity, usageUnit: unit }),
    rawUsageTypes: acc.rawUsageTypes,
  };
}

export function buildAccountDayCosts(lines: readonly CostLine[]): {
  costs: AccountDayCost[];
  warnings: CostWarning[];
} {
  const days = new Map<string, DayAccumulator>();
  const warnings: CostWarning[] = [];
  const warn = (warning: CostWarning) => {
    const seen = warnings.some(
      (w) =>
        w.usageType === warning.usageType &&
        w.accountId === warning.accountId &&
        w.reason === warning.reason,
    );
    if (!seen) warnings.push(warning);
  };

  for (const line of lines) {
    if (line.amount < 0) {
      warn({
        usageType: line.usageType,
        accountId: line.accountId,
        reason: "negative-amount",
      });
      continue;
    }

    const dayKey = `${line.accountId}\u0000${line.date}`;
    let day = days.get(dayKey);
    if (!day) {
      day = {
        accountId: line.accountId,
        date: line.date,
        models: new Map(),
        nonModel: new Map(),
      };
      days.set(dayKey, day);
    }

    const result = classifyUsageType(line.usageType, line.service);
    if (result.kind === "model") {
      if (result.key === "other") {
        warn({
          usageType: line.usageType,
          accountId: line.accountId,
          reason: "other-model",
        });
      }
      const entry = day.models.get(result.key) ?? {
        cost: 0,
        rawUsageTypes: [],
      };
      entry.cost += line.amount;
      addUnique(entry.rawUsageTypes, line.usageType);
      day.models.set(result.key, entry);
      continue;
    }

    const category: NonModelCategory =
      result.kind === "nonModel" ? result.category : "unclassified";
    if (result.kind === "unclassified") {
      warn({
        usageType: line.usageType,
        accountId: line.accountId,
        reason: "unclassified",
      });
    }
    const entry = day.nonModel.get(category) ?? {
      cost: 0,
      quantity: 0,
      units: new Set<string>(),
      rawUsageTypes: [],
    };
    entry.cost += line.amount;
    entry.quantity += line.quantity;
    entry.units.add(line.unit);
    addUnique(entry.rawUsageTypes, line.usageType);
    day.nonModel.set(category, entry);
  }

  const costs = [...days.values()].map((day) => ({
    accountId: day.accountId,
    date: day.date,
    models: Object.fromEntries(day.models) as AccountDayCost["models"],
    nonModel: Object.fromEntries(
      [...day.nonModel].map(([category, acc]) => [
        category,
        toCharge(category, acc),
      ]),
    ) as AccountDayCost["nonModel"],
  }));

  return { costs, warnings };
}
