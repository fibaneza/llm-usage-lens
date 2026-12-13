import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  BedrockPriceTableSchema,
  COLLECTOR_REGION,
  TABLE_NAME_DEFAULT,
} from "@llm-usage-lens/shared";
import type { AccountMeta, BedrockPriceEntry } from "@llm-usage-lens/shared";

import type { HourlyTokens } from "../src/core/fallback";
import type { CollectorResult } from "../src/handler";
import { runCollector } from "../src/handler";
import type {
  AccountDayUsage,
  CostLine,
  CostSource,
  HourlySource,
  Logger,
  UsageProvider,
} from "../src/ports";
import { createAccountRegistry } from "../src/sinks/account-registry";
import { createRollupWriter } from "../src/sinks/rollup-writer";
import { stdoutLogger } from "../src/stdout-logger";

// System Architecture - Collector code layout: scripts/run-local.ts is a local
// run into DynamoDB Local with in-memory sources and a small built-in data
// set; never deployed, never AWS (Rule 50.1, 50.7). It reads process.env
// directly: scripts are the documented exception to Rule 50.2.
const DEFAULT_ENDPOINT = "http://localhost:8000";
const DAY_MS = 86_400_000;
const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "dynamodb-local",
]);

// Twin of isLocalEndpoint in scripts/lib/dynamodb-local.ts (repo-root scripts
// are not importable from a workspace package).
export function assertLocalEndpoint(endpoint: string): void {
  let hostname: string | undefined;
  try {
    hostname = new URL(endpoint).hostname;
  } catch {
    hostname = undefined;
  }
  if (hostname === undefined || !LOCAL_HOSTNAMES.has(hostname)) {
    throw new Error(
      "Refusing to run against a non-local DYNAMODB_ENDPOINT: the local run targets DynamoDB Local only (localhost, 127.0.0.1, [::1], dynamodb-local).",
    );
  }
}

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

const SONNET_MODEL_ID = "anthropic.claude-sonnet-4-20250514-v1:0";
const LOCAL_PRICES: readonly BedrockPriceEntry[] =
  BedrockPriceTableSchema.parse([
    {
      modelId: SONNET_MODEL_ID,
      effectiveFrom: "2020-01-01T00:00:00Z",
      input: 3,
      output: 15,
      section: "geo-and-in-region",
      region: COLLECTOR_REGION,
      source: "built-in local data set (not real prices)",
      recordedAt: "2026-12-01",
    },
  ]);

const INPUT_TOKENS = 2_000_000;
const OUTPUT_TOKENS = 500_000;

export type LocalDataSet = {
  costs: CostSource;
  cloudWatch: UsageProvider;
  cloudTrail: UsageProvider;
  hourly: HourlySource;
  prices: readonly BedrockPriceEntry[];
};

export function buildLocalDataSet(input: {
  accounts: readonly AccountMeta[];
  now: Date;
}): LocalDataSet {
  const today = utcDay(input.now);
  const yesterday = utcDay(new Date(input.now.getTime() - DAY_MS));
  const ids = input.accounts.map((a) => a.accountId);

  const costLines: CostLine[] = ids.flatMap((accountId) => [
    {
      accountId,
      date: yesterday,
      usageType: "USE1-ClaudeSonnet-input-tokens",
      service: "Amazon Bedrock",
      unit: "USD",
      amount: 6,
      quantity: INPUT_TOKENS,
    },
    {
      accountId,
      date: yesterday,
      usageType: "USE1-ClaudeSonnet-output-tokens",
      service: "Amazon Bedrock",
      unit: "USD",
      amount: 7.5,
      quantity: OUTPUT_TOKENS,
    },
  ]);

  const usage = (
    accountId: string,
    date: string,
    attributed: boolean,
  ): AccountDayUsage => ({
    accountId,
    date,
    models: {
      "claude-sonnet": {
        inputTokens: INPUT_TOKENS,
        outputTokens: OUTPUT_TOKENS,
        invocations: 40,
        byUser: attributed
          ? {
              "dev@example.com": {
                inputTokens: INPUT_TOKENS,
                outputTokens: OUTPUT_TOKENS,
                invocations: 40,
              },
            }
          : {},
        byService: attributed
          ? {
              "payments-api": {
                inputTokens: INPUT_TOKENS,
                outputTokens: OUTPUT_TOKENS,
                invocations: 40,
              },
            }
          : {},
      },
    },
  });
  const days = [yesterday, today];
  const cloudWatchRows = ids.flatMap((id) =>
    days.map((date) => usage(id, date, false)),
  );
  const cloudTrailRows = ids.flatMap((id) =>
    days.map((date) => usage(id, date, true)),
  );
  const hourlyRows: HourlyTokens[] = ids.map((accountId) => ({
    accountId,
    modelKey: "claude-sonnet",
    modelId: SONNET_MODEL_ID,
    hour: `${today}T00:00:00Z`,
    inputTokens: INPUT_TOKENS,
    outputTokens: OUTPUT_TOKENS,
  }));

  const forAccounts = <T extends { accountId: string; date: string }>(
    rows: readonly T[],
    accounts: readonly AccountMeta[],
    range: { from: string; to: string },
  ) =>
    rows.filter(
      (r) =>
        accounts.some((a) => a.accountId === r.accountId) &&
        r.date >= range.from &&
        r.date <= range.to,
    );

  return {
    costs: {
      costs: async (accounts, range) => forAccounts(costLines, accounts, range),
    },
    cloudWatch: {
      usage: async (accounts, range) =>
        forAccounts(cloudWatchRows, accounts, range),
    },
    cloudTrail: {
      usage: async (accounts, range) =>
        forAccounts(cloudTrailRows, accounts, range),
    },
    hourly: {
      hourly: async (accounts, range) =>
        hourlyRows.filter(
          (r) =>
            accounts.some((a) => a.accountId === r.accountId) &&
            r.hour.slice(0, 10) >= range.from &&
            r.hour.slice(0, 10) <= range.to,
        ),
    },
    prices: LOCAL_PRICES,
  };
}

export type RunLocalDeps = {
  createClient(target: {
    endpoint: string;
    region: string;
  }): DynamoDBDocumentClient;
  logger?: Logger;
};

export async function runLocal(
  env: Record<string, string | undefined>,
  deps: RunLocalDeps,
): Promise<CollectorResult> {
  const endpoint = env.DYNAMODB_ENDPOINT ?? DEFAULT_ENDPOINT;
  assertLocalEndpoint(endpoint);
  const tableName = env.DYNAMODB_TABLE_NAME ?? TABLE_NAME_DEFAULT;

  const client = deps.createClient({ endpoint, region: COLLECTOR_REGION });
  const registry = createAccountRegistry({ client, tableName });
  const accounts = await registry.activeAccounts();
  // A local run is always the daily run (CE1): pin the clock to 12:00 UTC of
  // today so the cost source is read whatever the hour.
  const real = new Date();
  const now = new Date(
    Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 12),
  );
  const dataSet = buildLocalDataSet({ accounts, now });
  return runCollector({
    registry,
    costs: dataSet.costs,
    cloudWatch: dataSet.cloudWatch,
    cloudTrail: dataSet.cloudTrail,
    hourly: dataSet.hourly,
    prices: dataSet.prices,
    sink: createRollupWriter({ client, tableName }),
    clock: { now: () => now },
    logger: deps.logger ?? stdoutLogger,
    retentionDays: 365,
  });
}

function createLocalClient(target: {
  endpoint: string;
  region: string;
}): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(
    new DynamoDBClient({
      endpoint: target.endpoint,
      region: target.region,
      // Dummy values DynamoDB Local requires; not real keys (Rule 50.1).
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    }),
  );
}

async function main(): Promise<void> {
  const result = await runLocal(process.env, {
    createClient: createLocalClient,
  });
  process.stdout.write(
    `run complete: status ${result.syncStatus.status}, ${result.itemsWritten} rollups written, ${result.priceMissing} priceMissing\n`,
  );
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const name = error instanceof Error ? error.name : "Error";
    const message =
      error instanceof Error && error.message.startsWith("Refusing")
        ? error.message
        : name;
    process.stderr.write(`run:local failed: ${message}\n`);
    process.exitCode = 1;
  });
}
