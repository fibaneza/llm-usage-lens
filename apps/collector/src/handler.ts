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

class SourceFailure extends Error {
  constructor(readonly source: string) {
    super(source);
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
    throw new SourceFailure(`${source} failed (${name})`);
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
): Promise<CollectorResult> {
  const started = deps.clock.now();
  // Three UTC days: the day before yesterday is re-read while its cost may
  // still be unfinalised (Two-Day Refresh Strategy, Measured; amended 2026-12-13).
  const readCosts = started.getUTCHours() === DAILY_COST_RUN_UTC_HOUR;
  const range = {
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
      const message =
        error instanceof SourceFailure
          ? error.message
          : error instanceof Error
            ? error.name
            : "Error";
      errors.push({ accountId: account.accountId, message });
      deps.logger.warn("accountFailed", { accountId: account.accountId });
    }
  }

  if (items.length > 0) await deps.sink.writeRollups(items);

  const finished = deps.clock.now();
  const total = accounts.length;
  const failed = errors.length;
  const syncStatus: SyncStatus = {
    lastRunAt: finished.toISOString(),
    nextScheduledAt: nextScheduledAt(finished),
    status: failed === 0 ? "success" : failed === total ? "error" : "partial",
    accountsTotal: total,
    accountsSuccess: total - failed,
    accountsFailed: failed,
    errors,
    durationMs: finished.getTime() - started.getTime(),
  };
  await deps.sink.writeSyncStatus(syncStatus);
  deps.logger.info("runComplete");

  return { syncStatus, itemsWritten: items.length, priceMissing };
}
