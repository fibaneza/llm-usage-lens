import type {
  AccountMeta,
  DailyRollupItem,
  SyncStatus,
} from "@llm-usage-lens/shared";

import type { HourlyTokens } from "./core/fallback";

// Source: docs/specs/2026-05-15-system-architecture.md - "Collector code
// layout" (the only seam between the pure core and AWS) and the
// `UsageProvider` abstraction. Types only; the adapters live in
// src/sources/** and src/sinks/**.

/** Inclusive UTC calendar days, `YYYY-MM-DD` (Rule 20.1). */
export type DateRange = { from: string; to: string };

export type TokenCounts = {
  inputTokens: number;
  outputTokens: number;
  invocations: number;
};

/** The non-cost half of a rollup for one canonical model. */
export type ModelUsage = TokenCounts & {
  byUser: Record<string, TokenCounts>;
  byService: Record<string, TokenCounts>;
};

export type AccountDayUsage = {
  accountId: string;
  date: string;
  models: Record<string, ModelUsage>;
};

export type UsageProvider = {
  usage(
    accounts: readonly AccountMeta[],
    range: DateRange,
  ): Promise<AccountDayUsage[]>;
};

/** One Cost Explorer usage record, exact USD (Rule 20.2, 20.3). */
export type CostLine = {
  accountId: string;
  date: string;
  usageType: string;
  // The Cost Explorer SERVICE; classifies Marketplace rows (G6).
  service: string;
  unit: string;
  amount: number;
  quantity: number;
};

export type CostSource = {
  costs(
    accounts: readonly AccountMeta[],
    range: DateRange,
  ): Promise<CostLine[]>;
};

/** A raw Bedrock model id or an inference-profile ARN to a raw model id. */
export type ModelResolver = {
  resolve(modelIdOrProfileArn: string): Promise<string>;
};

export type AccountRegistry = {
  activeAccounts(): Promise<AccountMeta[]>;
};

export type RollupSink = {
  writeRollups(items: readonly DailyRollupItem[]): Promise<void>;
  writeSyncStatus(status: SyncStatus): Promise<void>;
};

export type Clock = {
  now(): Date;
};

/** Hourly tokens by model, for today's price-table estimate (Today's cost fallback). */
export type HourlySource = {
  hourly(
    accounts: readonly AccountMeta[],
    range: DateRange,
  ): Promise<HourlyTokens[]>;
};

/** Warnings carry a usage type, an account id and a model key only (Rule 50.6). */
export type LogFields = {
  usageType?: string;
  accountId?: string;
  modelKey?: string;
  /** A count only, e.g. rows skipped (amended 2026-12-13, CL4 W2). */
  malformed?: number;
  /** The run's outcome (CR-D4). */
  status?: "success" | "partial" | "error";
  /** The failed source name, e.g. "cloudwatch source" (CR-D4). */
  source?: string;
  /** An error's class name only, never its message (Rule 50.6, CR-D4). */
  errorClass?: string;
};

export type Logger = {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
};
