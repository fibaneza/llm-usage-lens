// Deletes this run's integration tables (`bedrock-usage-test-<pid>-<slot>-<suffix>`,
// one per test file; see integration-file-table.ts) once the run ends, so
// DynamoDB Local does not accumulate tables.
import {
  DeleteTableCommand,
  DynamoDBClient,
  ListTablesCommand,
  ResourceNotFoundException,
} from "@aws-sdk/client-dynamodb";
import type { TestProject } from "vitest/node";

import { isLocalEndpoint } from "../../../../scripts/lib/dynamodb-local";
import { sweepTestTables } from "../../../../scripts/lib/test-tables";

const TEST_TABLE_PREFIX = "bedrock-usage-test-";
const DELETE_CONCURRENCY = 8;

// Testing guide - Stale test tables, ET-D6: age comes from CreationDateTime.
export async function sweepStaleTestTables(opts: {
  client: DynamoDBClient;
  endpoint: string;
  now: Date;
  maxAgeMs?: number;
  keep?: readonly string[];
}): Promise<string[]> {
  return sweepTestTables(opts);
}

export async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const env = project.config.env;
  if (env.DYNAMODB_ENDPOINT) {
    const client = new DynamoDBClient({
      endpoint: env.DYNAMODB_ENDPOINT,
      region: env.AWS_REGION,
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    });
    try {
      await sweepStaleTestTables({
        client,
        endpoint: env.DYNAMODB_ENDPOINT,
        now: new Date(),
        keep: env.INTEGRATION_TABLE_BASE ? [env.INTEGRATION_TABLE_BASE] : [],
      });
    } finally {
      client.destroy();
    }
  }
  return () => deleteRunTables(env);
}

async function deleteRunTables(
  env: Record<string, string | undefined>,
): Promise<void> {
  const base = env.INTEGRATION_TABLE_BASE;
  if (!base?.startsWith(TEST_TABLE_PREFIX)) return;
  if (!env.DYNAMODB_ENDPOINT || !isLocalEndpoint(env.DYNAMODB_ENDPOINT)) {
    throw new Error(
      `Refusing to delete tables on non-local DYNAMODB_ENDPOINT "${env.DYNAMODB_ENDPOINT}"`,
    );
  }
  // Trailing dash: never matches another pid that shares this pid's digits.
  const runPrefix = `${base}-`;
  const client = new DynamoDBClient({
    endpoint: env.DYNAMODB_ENDPOINT,
    region: env.AWS_REGION,
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
  });
  try {
    let startName: string | undefined;
    do {
      const page = await client.send(
        new ListTablesCommand({ ExclusiveStartTableName: startName }),
      );
      const names = (page.TableNames ?? []).filter(
        (name) =>
          name.startsWith(TEST_TABLE_PREFIX) && name.startsWith(runPrefix),
      );
      for (let i = 0; i < names.length; i += DELETE_CONCURRENCY) {
        await Promise.all(
          names.slice(i, i + DELETE_CONCURRENCY).map(async (name) => {
            try {
              await client.send(new DeleteTableCommand({ TableName: name }));
            } catch (error) {
              if (!(error instanceof ResourceNotFoundException)) throw error;
            }
          }),
        );
      }
      startName = page.LastEvaluatedTableName;
    } while (startName);
  } finally {
    client.destroy();
  }
}
