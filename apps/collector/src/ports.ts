import type {
  AccountMeta,
  DailyRollupItem,
  SyncStatus,
} from "@llm-usage-lens/shared";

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

/** Warnings carry a usage type and an account id only (Rule 50.6). */
export type LogFields = { usageType?: string; accountId?: string };

export type Logger = {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
};
