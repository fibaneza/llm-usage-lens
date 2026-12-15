import type {
  AccountMeta,
  BedrockPriceEntry,
  DailyRollupItem,
  SyncError,
  SyncStatus,
} from "@llm-usage-lens/shared";

import { nextScheduledAt } from "./core/sync-status";
import { buildRollups } from "./core/rollup";
import type {
  AccountRegistry,
  Clock,
  CostSource,
  HourlySource,
  Logger,
  RollupSink,
  UsageProvider,
} from "./ports";

// Source: docs/specs/2026-05-15-system-architecture.md - Lambda Collector Flow
// steps 1, 6 and 7; Collector code layout (Writes, Partial failure);
// Two-Day Refresh Strategy.
export type CollectorDeps = {
  registry: AccountRegistry;
  costs: CostSource;
  cloudWatch: UsageProvider;
  cloudTrail: UsageProvider;
  hourly: HourlySource;
  sink: RollupSink;
  clock: Clock;
  logger: Logger;
  prices: readonly BedrockPriceEntry[];
  retentionDays: number;
};

export type CollectorResult = {
  syncStatus: SyncStatus;
  itemsWritten: number;
  priceMissing: number;
};

const DAY_MS = 86_400_000;
// Cost Explorer is read once a day, by the run starting in this UTC hour
// (System Architecture - Two-Day Refresh Strategy, "Cost Explorer once a day",
// user 2026-12-14, unit CE1).
const DAILY_COST_RUN_UTC_HOUR = 12;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

const BACKFILL_MAX_DAYS = 14;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type RunOptions = { backfill?: { from: string; to: string } };

const isRealDay = (day: string) =>
  DAY_PATTERN.test(day) && utcDay(new Date(`${day}T00:00:00Z`)) === day;

// CR-D5: a manual backfill range is UTC days, from <= to <= today, at most
// 14 days counted inclusively. Shared with the Lambda entry's event parsing.
export function assertBackfillRange(
  range: { from: string; to: string },
  now: Date,
): void {
  if (!isRealDay(range.from) || !isRealDay(range.to)) {
    throw new Error("Invalid backfill range: dates must be YYYY-MM-DD");
  }
  if (range.from > range.to) {
    throw new Error("Invalid backfill range: from is after to");
  }
  if (range.to > utcDay(now)) {
    throw new Error("Invalid backfill range: to is in the future");
  }
  const days =
    (Date.parse(`${range.to}T00:00:00Z`) -
      Date.parse(`${range.from}T00:00:00Z`)) /
      DAY_MS +
    1;
  if (days > BACKFILL_MAX_DAYS) {
    throw new Error(
      `Invalid backfill range: at most ${BACKFILL_MAX_DAYS} days`,
    );
  }
}

class SourceFailure extends Error {
  constructor(
    readonly source: string,
    readonly errorClass: string,
  ) {
    super(`${source} failed (${errorClass})`);
  }
}

// A failed call is reported by source and error class only: a SDK error can
// echo a role ARN or a token (Rule 50.6, T-CL18).
async function fromSource<T>(
  source: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    throw new SourceFailure(source, name);
  }
}

async function collectAccount(
  deps: CollectorDeps,
  account: AccountMeta,
  range: { from: string; to: string },
  now: Date,
  readCosts: boolean,
): Promise<{
  items: DailyRollupItem[];
  warnings: ReturnType<typeof buildRollups>["warnings"];
}> {
  const one = [account];
  const costLines = readCosts
    ? await fromSource("cost source", () => deps.costs.costs(one, range))
    : [];
  const cloudWatch = await fromSource("cloudwatch source", () =>
    deps.cloudWatch.usage(one, range),
  );
  const cloudTrail = await fromSource("cloudtrail source", () =>
    deps.cloudTrail.usage(one, range),
  );
  const hourly = await fromSource("hourly source", () =>
    deps.hourly.hourly(one, range),
  );
  return buildRollups({
    accounts: one,
    costLines,
    cloudWatch,
    cloudTrail,
    hourly,
    prices: deps.prices,
    now,
    retentionDays: deps.retentionDays,
  });
}

export async function runCollector(
  deps: CollectorDeps,
  options: RunOptions = {},
): Promise<CollectorResult> {
  const started = deps.clock.now();
  const { backfill } = options;
  if (backfill) assertBackfillRange(backfill, started);
  // Three UTC days: the day before yesterday is re-read while its cost may
  // still be unfinalised (Two-Day Refresh Strategy, Measured; amended 2026-12-13).
  const readCosts =
    backfill !== undefined || started.getUTCHours() === DAILY_COST_RUN_UTC_HOUR;
  const range = backfill ?? {
    from: readCosts
      ? utcDay(new Date(started.getTime() - 2 * DAY_MS))
      : utcDay(started),
    to: utcDay(started),
  };
  const accounts = await deps.registry.activeAccounts();

  const items: DailyRollupItem[] = [];
  const errors: SyncError[] = [];
  let priceMissing = 0;
  for (const account of accounts) {
    try {
      const built = await collectAccount(
        deps,
        account,
        range,
        started,
        readCosts,
      );
      if (built.items.length > 0) {
        try {
          await deps.sink.writeRollups(built.items);
        } catch (error) {
          throw new SourceFailure(
            "rollup write",
            error instanceof Error ? error.name : "Error",
          );
        }
      }
      items.push(...built.items);
      for (const warning of built.warnings) {
        deps.logger.warn(`cost-${warning.reason}`, {
          usageType: warning.usageType,
          accountId: warning.accountId,
        });
      }
      for (const item of built.items) {
        for (const [modelKey, model] of Object.entries(item.models)) {
          if (!model?.priceMissing) continue;
          priceMissing += 1;
          deps.logger.warn("priceMissing", {
            accountId: item.accountId,
            modelKey,
          });
        }
      }
    } catch (error) {
      const failure =
        error instanceof SourceFailure
          ? error
          : new SourceFailure(
              "collect",
              error instanceof Error ? error.name : "Error",
            );
      const message =
        error instanceof SourceFailure ? error.message : failure.errorClass;
      errors.push({ accountId: account.accountId, message });
      deps.logger.warn("accountFailed", {
        accountId: account.accountId,
        source: failure.source,
        errorClass: failure.errorClass,
      });
      if (readCosts && failure.source === "cost source") {
        deps.logger.warn("costRunFailed", { accountId: account.accountId });
      }
    }
  }

  const finished = deps.clock.now();
  const total = accounts.length;
  const failed = errors.length;
  const status =
    failed === 0 ? "success" : failed === total ? "error" : "partial";
  const syncStatus: SyncStatus = {
    lastRunAt: finished.toISOString(),
    nextScheduledAt: nextScheduledAt(finished),
    status,
    accountsTotal: total,
    accountsSuccess: total - failed,
    accountsFailed: failed,
    errors,
    durationMs: finished.getTime() - started.getTime(),
  };
  await deps.sink.writeSyncStatus(syncStatus);
  deps.logger.info("runComplete", { status });

  return { syncStatus, itemsWritten: items.length, priceMissing };
}
