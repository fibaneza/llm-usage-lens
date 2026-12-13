import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { loadConfig } from "./config";
import type { CollectorConfig } from "./config";
import { runCollector } from "./handler";
import type { CollectorResult } from "./handler";
import { createAccountRegistry } from "./sinks/account-registry";
import { createRollupWriter } from "./sinks/rollup-writer";
import type { Logger } from "./ports";
import { createSources } from "./sources/create-sources";
import type { CollectorSources } from "./sources/create-sources";
import { stdoutLogger } from "./stdout-logger";

// Source: implementation-phases - Round 5, unit CL5 Verify: the Lambda entry
// validates its configuration first (loadConfig, the T-CL19 region guard),
// then builds every client through the default credential chain only - no
// credentials, keys or endpoint are passed (Rule 50.1). The function's
// reserved concurrency of 1 is the stale-run guard (CollectorStack).
export type LambdaFactories = {
  documentClient(config: CollectorConfig): DynamoDBDocumentClient;
  sources(config: CollectorConfig, logger?: Logger): CollectorSources;
};

const defaultFactories: LambdaFactories = {
  documentClient: (config) =>
    DynamoDBDocumentClient.from(new DynamoDBClient({ region: config.region })),
  sources: createSources,
};

export function createLambdaHandler(
  env: Readonly<Record<string, string | undefined>>,
  factories: LambdaFactories,
): () => Promise<CollectorResult> {
  return async () => {
    const config = loadConfig(env);
    const client = factories.documentClient(config);
    const sources = factories.sources(config, stdoutLogger);
    return runCollector({
      registry: createAccountRegistry({ client, tableName: config.tableName }),
      sink: createRollupWriter({ client, tableName: config.tableName }),
      costs: sources.costs,
      cloudWatch: sources.cloudWatch,
      cloudTrail: sources.cloudTrail,
      hourly: sources.hourly,
      prices: sources.prices,
      clock: { now: () => new Date() },
      logger: stdoutLogger,
      retentionDays: config.retentionDays,
    });
  };
}

export const handler = createLambdaHandler(process.env, defaultFactories);
