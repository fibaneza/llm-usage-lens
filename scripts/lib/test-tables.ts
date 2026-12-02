import {
  DeleteTableCommand,
  DescribeTableCommand,
  ListTablesCommand,
  ResourceNotFoundException,
} from "@aws-sdk/client-dynamodb";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";

import { isLocalEndpoint } from "./dynamodb-local";

// Testing guide - Stale test tables (ET-D6, ET-D8): the only names the sweep
// and the clean-up script may list, describe or delete.
export const TEST_TABLE_PREFIX = "bedrock-usage-test-";
export const STALE_TEST_TABLE_MS = 3 * 3_600_000;

export type SweepOptions = {
  client: DynamoDBClient;
  endpoint: string;
  now: Date;
  maxAgeMs?: number;
  /** Run base names; a table is kept when its name starts with "<base>-". */
  keep?: readonly string[];
  /** Delete every test table whatever its age (ET-D7 --all). */
  all?: boolean;
};

export async function sweepTestTables(opts: SweepOptions): Promise<string[]> {
  if (!isLocalEndpoint(opts.endpoint)) {
    throw new Error(
      `Refusing to sweep tables on non-local DYNAMODB_ENDPOINT "${opts.endpoint}"`,
    );
  }
  const maxAgeMs = opts.maxAgeMs ?? STALE_TEST_TABLE_MS;
  const keepPrefixes = (opts.keep ?? []).map((base) => `${base}-`);
  const deleted: string[] = [];
  let startName: string | undefined;
  do {
    const page = await opts.client.send(
      new ListTablesCommand({ ExclusiveStartTableName: startName }),
    );
    const candidates = (page.TableNames ?? []).filter(
      (name) =>
        name.startsWith(TEST_TABLE_PREFIX) &&
        !keepPrefixes.some((prefix) => name.startsWith(prefix)),
    );
    for (const name of candidates) {
      try {
        if (!opts.all) {
          const described = await opts.client.send(
            new DescribeTableCommand({ TableName: name }),
          );
          const created = described.Table?.CreationDateTime;
          if (!created || opts.now.getTime() - created.getTime() <= maxAgeMs) {
            continue;
          }
        }
        await opts.client.send(new DeleteTableCommand({ TableName: name }));
        deleted.push(name);
      } catch (error) {
        if (!(error instanceof ResourceNotFoundException)) throw error;
      }
    }
    startName = page.LastEvaluatedTableName;
  } while (startName);
  return deleted;
}
