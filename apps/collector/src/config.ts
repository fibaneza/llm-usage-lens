import { COLLECTOR_REGION } from "@llm-usage-lens/shared";
import { z } from "zod";

// Source: docs/specs/2026-05-15-system-architecture.md - "Collector code
// layout" (src/config.ts: a region other than COLLECTOR_REGION is refused)
// and "Configuration file" (retention 30-3650, default 365). The Lambda reads
// its environment here and nowhere else (Rule 60.19). An error names the
// variable, never its value (Rule 50.6).
const unsetIfEmpty = (value: unknown) => (value === "" ? undefined : value);

const RETENTION_MIN = 30;
const RETENTION_MAX = 3650;

const EnvSchema = z.object({
  DYNAMODB_TABLE_NAME: z.string().min(1),
  AWS_REGION: z.literal(COLLECTOR_REGION),
  // Both optional (Platform - Inputs, SC-D6, SC-D7): no role means Cost
  // Explorer with the collector's own role; no store means no Lake query.
  COST_EXPLORER_ROLE_ARN: z.preprocess(
    unsetIfEmpty,
    z
      .string()
      .regex(/^arn:aws:iam::\d{12}:role\/\S+$/)
      .optional(),
  ),
  // Enters the CloudTrail Lake query text: no quote, space or other character.
  EVENT_DATA_STORE_ID: z.preprocess(
    unsetIfEmpty,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  ),
  USAGE_SOURCE: z.preprocess(
    unsetIfEmpty,
    z.enum(["cloudwatch", "otel"]).default("cloudwatch"),
  ),
  DAILY_ROLLUP_RETENTION_DAYS: z.preprocess(
    unsetIfEmpty,
    z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().min(RETENTION_MIN).max(RETENTION_MAX))
      .default(365),
  ),
  DYNAMODB_ENDPOINT: z.preprocess(unsetIfEmpty, z.url().optional()),
});

export type CollectorConfig = {
  tableName: string;
  region: typeof COLLECTOR_REGION;
  costExplorerRoleArn?: string;
  eventDataStoreId?: string;
  usageSource: "cloudwatch" | "otel";
  retentionDays: number;
  endpoint?: string;
};

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
): CollectorConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const names = [
      ...new Set(parsed.error.issues.map((issue) => String(issue.path[0]))),
    ];
    throw new Error(`Invalid collector environment: ${names.join(", ")}`);
  }
  const value = parsed.data;
  return {
    tableName: value.DYNAMODB_TABLE_NAME,
    region: value.AWS_REGION,
    ...(value.COST_EXPLORER_ROLE_ARN
      ? { costExplorerRoleArn: value.COST_EXPLORER_ROLE_ARN }
      : {}),
    ...(value.EVENT_DATA_STORE_ID
      ? { eventDataStoreId: value.EVENT_DATA_STORE_ID }
      : {}),
    usageSource: value.USAGE_SOURCE,
    retentionDays: value.DAILY_ROLLUP_RETENTION_DAYS,
    ...(value.DYNAMODB_ENDPOINT ? { endpoint: value.DYNAMODB_ENDPOINT } : {}),
  };
}
