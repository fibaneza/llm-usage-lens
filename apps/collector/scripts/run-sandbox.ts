import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BedrockClient } from "@aws-sdk/client-bedrock";
import { CloudTrailClient } from "@aws-sdk/client-cloudtrail";
import {
  CloudWatchClient,
  GetMetricDataCommand,
  ListMetricsCommand,
} from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient } from "@aws-sdk/client-cost-explorer";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  BEDROCK_PRICES_AP_SOUTHEAST_2,
  COLLECTOR_REGION,
  TABLE_NAME_DEFAULT,
} from "@llm-usage-lens/shared";

import type { CollectorResult } from "../src/handler";
import { runCollector } from "../src/handler";
import type {
  AccountRegistry,
  CostSource,
  Logger,
  RollupSink,
  UsageProvider,
} from "../src/ports";
import { createAccountRegistry } from "../src/sinks/account-registry";
import { createRollupWriter } from "../src/sinks/rollup-writer";
import { stsAssumeRole } from "../src/sources/aws-clients";
import type { SdkClient } from "../src/sources/client";
import { createCloudTrailLakeSource } from "../src/sources/cloudtrail-lake";
import { createCloudWatchSource } from "../src/sources/cloudwatch";
import { createCostExplorerSource } from "../src/sources/cost-explorer";
import { createProfileResolver } from "../src/sources/profile-resolver";
import { stdoutLogger } from "../src/stdout-logger";
import { assertLocalEndpoint } from "./run-local";

// System Architecture - Collector code layout: scripts/run-sandbox.ts runs the
// real source adapters against ONE AWS account (the caller's SSO profile,
// e.g. the bedrock-simulator sandbox) and writes rollups to DynamoDB Local
// only. Read-only AWS calls, never deployed. Credentials: the default chain
// through AWS_PROFILE only, no static keys (Rule 50.1); ap-southeast-2 only,
// Cost Explorer from us-east-1 (Rule 50.7). Scripts read process.env directly
// (Rule 50.2 exception). Guide: docs/guides/collector-local-run.md.

const DEFAULT_ENDPOINT = "http://localhost:8000";
const COST_EXPLORER_REGION = "us-east-1";
const DAILY_COST_RUN_UTC_HOUR = 12;
const HOUR_MS = 3_600_000;
const STATIC_KEY_VARS = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
] as const;
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/\S+$/;
const EVENT_DATA_STORE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * role: assume COST_EXPLORER_ROLE_ARN, as the Lambda does.
 * profile: call Cost Explorer with the profile's own credentials (a member
 *   account sees its own costs).
 * skip: an hourly run; Cost Explorer is not called (CE1).
 */
export type CostsMode = "role" | "profile" | "skip";
const COSTS_MODES: readonly string[] = ["role", "profile", "skip"];
const isCostsMode = (value: string): value is CostsMode =>
  COSTS_MODES.includes(value);

export type SandboxOptions = {
  endpoint: string;
  tableName: string;
  costs: CostsMode;
  costExplorerRoleArn?: string;
  eventDataStoreId?: string;
};

const present = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

function readFlag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  if (at === -1) return undefined;
  const value = argv[at + 1];
  if (value === undefined) throw new Error(`Refusing: ${name} needs a value`);
  return value;
}

// Errors name the variable, never its value (Rule 50.6).
export function parseSandboxOptions(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
): SandboxOptions {
  if (!present(env.AWS_PROFILE)) {
    throw new Error(
      "Refusing: set AWS_PROFILE to an SSO profile (aws sso login --profile <name>)",
    );
  }
  for (const name of STATIC_KEY_VARS) {
    if (present(env[name])) {
      throw new Error(
        `Refusing: ${name} is set; static AWS keys are not used (Rule 50.1), unset it and use AWS_PROFILE`,
      );
    }
  }
  if (present(env.AWS_REGION) && env.AWS_REGION !== COLLECTOR_REGION) {
    throw new Error(`Refusing: AWS_REGION must be ${COLLECTOR_REGION}`);
  }
  const endpoint = present(env.DYNAMODB_ENDPOINT)
    ? env.DYNAMODB_ENDPOINT
    : DEFAULT_ENDPOINT;
  assertLocalEndpoint(endpoint);

  const roleArn = env.COST_EXPLORER_ROLE_ARN;
  if (present(roleArn) && !ROLE_ARN.test(roleArn)) {
    throw new Error("Refusing: COST_EXPLORER_ROLE_ARN is not an IAM role ARN");
  }
  const storeId = env.EVENT_DATA_STORE_ID;
  if (present(storeId) && !EVENT_DATA_STORE_ID.test(storeId)) {
    throw new Error(
      "Refusing: EVENT_DATA_STORE_ID must be the bare event data store id",
    );
  }

  const flag = readFlag(argv, "--costs");
  if (flag !== undefined && !isCostsMode(flag)) {
    throw new Error("Refusing: --costs must be role, profile or skip");
  }
  const costs: CostsMode = flag ?? (present(roleArn) ? "role" : "profile");
  if (costs === "role" && !present(roleArn)) {
    throw new Error("Refusing: --costs role needs COST_EXPLORER_ROLE_ARN");
  }

  return {
    endpoint,
    tableName: present(env.DYNAMODB_TABLE_NAME)
      ? env.DYNAMODB_TABLE_NAME
      : TABLE_NAME_DEFAULT,
    costs,
    ...(present(roleArn) ? { costExplorerRoleArn: roleArn } : {}),
    ...(present(storeId) ? { eventDataStoreId: storeId } : {}),
  };
}

// The collector's CloudWatch adapter is written for the monitoring account
// (System Architecture - step 4: OwningAccounts set as each query's
// AccountId). A standalone or source account, like the sandbox, answers
// ListMetrics without OwningAccounts (CL4 capture), so every metric would be
// dropped. This decorator attributes such rows to the caller and drops the
// caller's own AccountId from GetMetricData, which a non-monitoring account
// does not need. A monitoring account's answers pass through unchanged.
export function singleAccountCloudWatch(
  inner: SdkClient,
  ownAccountId: string,
): SdkClient {
  return {
    async send(command) {
      if (command instanceof GetMetricDataCommand) {
        const queries = (command.input.MetricDataQueries ?? []).map(
          ({ AccountId, ...rest }) =>
            AccountId === undefined || AccountId === ownAccountId
              ? rest
              : { ...rest, AccountId },
        );
        return inner.send(
          new GetMetricDataCommand({
            ...command.input,
            MetricDataQueries: queries,
          }),
        );
      }
      const answer = await inner.send(command);
      if (
        command instanceof ListMetricsCommand &&
        typeof answer === "object" &&
        answer !== null
      ) {
        const page = answer as {
          Metrics?: unknown[];
          OwningAccounts?: unknown[];
        };
        const metrics = page.Metrics ?? [];
        if ((page.OwningAccounts ?? []).length === 0 && metrics.length > 0) {
          return { ...page, OwningAccounts: metrics.map(() => ownAccountId) };
        }
      }
      return answer;
    },
  };
}

export type SandboxClients = {
  costExplorer: SdkClient;
  cloudWatch: SdkClient;
  cloudTrail: SdkClient;
  bedrock: SdkClient;
};

export type RunSandboxDeps = {
  createClients(options: SandboxOptions): SandboxClients;
  createStore(options: SandboxOptions): {
    registry: AccountRegistry;
    sink: RollupSink;
  };
  callerAccountId(): Promise<string>;
  now(): Date;
  logger?: Logger;
};

const noCosts: CostSource = { costs: async () => [] };
const noUsage: UsageProvider = { usage: async () => [] };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// The handler decides the daily cost run by the clock's UTC hour (CE1). A
// cost run is pinned to 12:00 UTC today; a skip run moves off the 12:00 hour.
function runClock(costs: CostsMode, real: Date): Date {
  if (costs !== "skip") {
    return new Date(
      Date.UTC(
        real.getUTCFullYear(),
        real.getUTCMonth(),
        real.getUTCDate(),
        DAILY_COST_RUN_UTC_HOUR,
      ),
    );
  }
  return real.getUTCHours() === DAILY_COST_RUN_UTC_HOUR
    ? new Date(real.getTime() - HOUR_MS)
    : real;
}

export async function runSandbox(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
  deps: RunSandboxDeps,
): Promise<CollectorResult> {
  const options = parseSandboxOptions(env, argv);
  const logger = deps.logger ?? stdoutLogger;
  const store = deps.createStore(options);
  const own = await deps.callerAccountId();

  const registered = await store.registry.activeAccounts();
  const target = registered.find((a) => a.accountId === own);
  if (target === undefined) {
    throw new Error(
      "Refusing: the profile's account is not an active account in the local registry; add it in Settings -> AWS accounts first",
    );
  }
  // Only the caller's account: another registered (seed) account would cost
  // Cost Explorer requests and Lake scans for no data.
  const registry: AccountRegistry = { activeAccounts: async () => [target] };

  const clients = deps.createClients(options);
  const resolver = createProfileResolver({ client: clients.bedrock });
  const cloudWatch = createCloudWatchSource({
    client: singleAccountCloudWatch(clients.cloudWatch, own),
    resolver,
  });
  let cloudTrail: UsageProvider = noUsage;
  if (options.eventDataStoreId !== undefined) {
    cloudTrail = createCloudTrailLakeSource({
      client: clients.cloudTrail,
      eventDataStoreId: options.eventDataStoreId,
      resolver,
      wait: sleep,
      logger,
    });
  } else {
    logger.warn("cloudtrail-lake-skipped");
  }

  const now = runClock(options.costs, deps.now());
  return runCollector({
    registry,
    sink: store.sink,
    costs:
      options.costs === "skip"
        ? noCosts
        : createCostExplorerSource({ client: clients.costExplorer }),
    cloudWatch,
    cloudTrail,
    hourly: cloudWatch,
    prices: BEDROCK_PRICES_AP_SOUTHEAST_2,
    clock: { now: () => now },
    logger,
    retentionDays: 365,
  });
}

// Every AWS client uses the default credential chain (AWS_PROFILE); none is
// given keys or an endpoint (Rule 50.1). DynamoDB Local gets its dummy pair.
const realDeps: RunSandboxDeps = {
  createClients: (options) => ({
    costExplorer: new CostExplorerClient({
      region: COST_EXPLORER_REGION,
      ...(options.costs === "role" && options.costExplorerRoleArn !== undefined
        ? {
            credentials: stsAssumeRole({
              roleArn: options.costExplorerRoleArn,
              roleSessionName: "llm-usage-lens-collector-local",
              region: COST_EXPLORER_REGION,
            }),
          }
        : {}),
    }),
    cloudWatch: new CloudWatchClient({ region: COLLECTOR_REGION }),
    cloudTrail: new CloudTrailClient({ region: COLLECTOR_REGION }),
    bedrock: new BedrockClient({ region: COLLECTOR_REGION }),
  }),
  createStore: (options) => {
    const client = DynamoDBDocumentClient.from(
      new DynamoDBClient({
        endpoint: options.endpoint,
        region: COLLECTOR_REGION,
        // Dummy values DynamoDB Local requires; not real keys (Rule 50.1).
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      }),
    );
    return {
      registry: createAccountRegistry({ client, tableName: options.tableName }),
      sink: createRollupWriter({ client, tableName: options.tableName }),
    };
  },
  callerAccountId: async () => {
    const answer = await new STSClient({ region: COLLECTOR_REGION }).send(
      new GetCallerIdentityCommand({}),
    );
    if (answer.Account === undefined) {
      throw new Error("Refusing: STS returned no account for the profile");
    }
    return answer.Account;
  },
  now: () => new Date(),
};

async function main(): Promise<void> {
  const result = await runSandbox(process.env, process.argv.slice(2), realDeps);
  process.stdout.write(
    `run complete: status ${result.syncStatus.status}, ${result.itemsWritten} rollups written, ${result.priceMissing} priceMissing\n`,
  ); // Already sanitised by the handler: "<source> failed (<ErrorClass>)".
  for (const failure of result.syncStatus.errors ?? []) {
    process.stdout.write(`account failed: ${failure.message}\n`);
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    // A SDK error can echo an ARN or a token: print its class only, except
    // this script's own refusals (Rule 50.6, T-CL18).
    const name = error instanceof Error ? error.name : "Error";
    const message =
      error instanceof Error && error.message.startsWith("Refusing")
        ? error.message
        : name;
    process.stderr.write(`run:sandbox failed: ${message}\n`);
    process.exitCode = 1;
  });
}
