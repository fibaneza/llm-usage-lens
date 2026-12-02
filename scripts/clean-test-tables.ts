import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { pathToFileURL } from "node:url";

import {
  createScriptClient,
  DEFAULT_ENDPOINT,
  log,
} from "./lib/dynamodb-local";
import { sweepTestTables } from "./lib/test-tables";

// Testing guide - Stale test tables, ET-D7 / ET-D8.
export async function cleanTestTables(opts: {
  client: DynamoDBClient;
  endpoint: string;
  now?: Date;
  all?: boolean;
  maxAgeMs?: number;
  keep?: readonly string[];
}): Promise<string[]> {
  return sweepTestTables({ ...opts, now: opts.now ?? new Date() });
}

async function main(): Promise<void> {
  const endpoint = process.env.DYNAMODB_ENDPOINT ?? DEFAULT_ENDPOINT;
  const all = process.argv.includes("--all");
  const client = createScriptClient({
    endpoint,
    region: process.env.AWS_REGION ?? "us-east-1",
    tableName: "",
  });
  try {
    const deleted = await cleanTestTables({ client, endpoint, all });
    log(`Deleted ${deleted.length} test table(s).`);
  } finally {
    client.destroy();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
