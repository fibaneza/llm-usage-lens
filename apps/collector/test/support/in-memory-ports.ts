import type {
  AccountMeta,
  DailyRollupItem,
  SyncStatus,
} from "@llm-usage-lens/shared";

import type { HourlyTokens } from "../../src/core/fallback";
import type {
  AccountDayUsage,
  AccountRegistry,
  Clock,
  CostLine,
  CostSource,
  DateRange,
  HourlySource,
  LogFields,
  Logger,
  RollupSink,
  UsageProvider,
} from "../../src/ports";

// Test-only in-memory ports for the collector handler tests (System
// Architecture - Collector code layout: the ports are the only seam between
// the core and AWS). No behaviour of the code under test lives here.

export const ACCOUNT_A = "123456789012";
export const ACCOUNT_B = "111122223333";
export const ACCOUNT_C = "000000000000";

export function accountMeta(accountId: string, suffix: string): AccountMeta {
  return {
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
  };
}

export type SourceCall = { accountIds: string[]; range: DateRange };

function guard(
  accounts: readonly AccountMeta[],
  failing: ReadonlySet<string>,
  message: (accountId: string) => string,
): void {
  for (const a of accounts) {
    if (failing.has(a.accountId)) throw new Error(message(a.accountId));
  }
}

const inRange = (date: string, range: DateRange) =>
  date >= range.from && date <= range.to;

export type FakeOptions = {
  failing?: ReadonlySet<string>;
  failureMessage?: (accountId: string) => string;
};

export function fakeCosts(
  lines: readonly CostLine[],
  options: FakeOptions = {},
): CostSource & { calls: SourceCall[] } {
  const calls: SourceCall[] = [];
  return {
    calls,
    async costs(accounts, range) {
      calls.push({ accountIds: accounts.map((a) => a.accountId), range });
      guard(
        accounts,
        options.failing ?? new Set(),
        options.failureMessage ?? ((id) => `costs failed for ${id}`),
      );
      return lines.filter(
        (l) =>
          accounts.some((a) => a.accountId === l.accountId) &&
          inRange(l.date, range),
      );
    },
  };
}

export function fakeUsage(
  rows: readonly AccountDayUsage[],
  options: FakeOptions = {},
): UsageProvider & { calls: SourceCall[] } {
  const calls: SourceCall[] = [];
  return {
    calls,
    async usage(accounts, range) {
      calls.push({ accountIds: accounts.map((a) => a.accountId), range });
      guard(
        accounts,
        options.failing ?? new Set(),
        options.failureMessage ?? ((id) => `usage failed for ${id}`),
      );
      return rows.filter(
        (r) =>
          accounts.some((a) => a.accountId === r.accountId) &&
          inRange(r.date, range),
      );
    },
  };
}

export function fakeHourly(
  rows: readonly HourlyTokens[],
  options: FakeOptions = {},
): HourlySource & { calls: SourceCall[] } {
  const calls: SourceCall[] = [];
  return {
    calls,
    async hourly(accounts, range) {
      calls.push({ accountIds: accounts.map((a) => a.accountId), range });
      guard(
        accounts,
        options.failing ?? new Set(),
        options.failureMessage ?? ((id) => `hourly failed for ${id}`),
      );
      return rows.filter(
        (r) =>
          accounts.some((a) => a.accountId === r.accountId) &&
          inRange(r.hour.slice(0, 10), range),
      );
    },
  };
}

export function fakeRegistry(
  accounts: readonly AccountMeta[],
): AccountRegistry {
  return { activeAccounts: async () => [...accounts] };
}

export function recordingSink(): RollupSink & {
  items: DailyRollupItem[];
  statuses: SyncStatus[];
} {
  const items: DailyRollupItem[] = [];
  const statuses: SyncStatus[] = [];
  return {
    items,
    statuses,
    async writeRollups(batch) {
      items.push(...batch);
    },
    async writeSyncStatus(status) {
      statuses.push(status);
    },
  };
}

export function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

// The first call is the start of the run; every later call is `elapsedMs`
// after it.
export function runClock(startIso: string, elapsedMs: number): Clock {
  const start = new Date(startIso);
  let first = true;
  return {
    now() {
      if (first) {
        first = false;
        return start;
      }
      return new Date(start.getTime() + elapsedMs);
    },
  };
}

export type LogCall = {
  level: "info" | "warn";
  event: string;
  fields?: LogFields;
};

export function spyLogger(): Logger & { calls: LogCall[] } {
  const calls: LogCall[] = [];
  return {
    calls,
    info(event, fields) {
      calls.push({ level: "info", event, ...(fields ? { fields } : {}) });
    },
    warn(event, fields) {
      calls.push({ level: "warn", event, ...(fields ? { fields } : {}) });
    },
  };
}
