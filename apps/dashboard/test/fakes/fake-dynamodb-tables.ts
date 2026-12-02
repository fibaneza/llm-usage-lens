import {
  DeleteTableCommand,
  DescribeTableCommand,
  ListTablesCommand,
  ResourceNotFoundException,
} from "@aws-sdk/client-dynamodb";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";

// Test-only stand-in for the table-level calls of the stale-table sweep and
// the clean-up script (testing guide - Stale test tables, ET-D6-ET-D8): lists
// named tables with a creation time, describes and deletes them, records every
// command, and throws on any other command. It never reaches a network, so the
// protected names (bedrock-usage, bedrock-usage-e2e, ...) are never at risk.
export type FakeTable = { name: string; createdAt: Date };

export type FakeTableClient = {
  client: DynamoDBClient;
  /** Every command sent, in order, e.g. "ListTables", "DeleteTable:name". */
  calls: string[];
  /** Names of the tables a DeleteTableCommand removed, in order. */
  deleted: string[];
};

export function fakeTableClient(
  tables: readonly FakeTable[],
  pageSize = 100,
): FakeTableClient {
  const live = new Map(tables.map((t) => [t.name, t.createdAt]));
  const calls: string[] = [];
  const deleted: string[] = [];
  const notFound = (name: string) =>
    new ResourceNotFoundException({
      message: `Table not found: ${name}`,
      $metadata: {},
    });

  const send = async (command: unknown): Promise<unknown> => {
    if (command instanceof ListTablesCommand) {
      calls.push("ListTables");
      const sorted = [...live.keys()].sort();
      const after = command.input.ExclusiveStartTableName;
      const rest =
        after === undefined ? sorted : sorted.filter((n) => n > after);
      const page = rest.slice(0, pageSize);
      return {
        TableNames: page,
        LastEvaluatedTableName:
          rest.length > page.length ? page[page.length - 1] : undefined,
      };
    }
    if (command instanceof DescribeTableCommand) {
      const name = command.input.TableName ?? "";
      calls.push(`DescribeTable:${name}`);
      const createdAt = live.get(name);
      if (!createdAt) throw notFound(name);
      return { Table: { TableName: name, CreationDateTime: createdAt } };
    }
    if (command instanceof DeleteTableCommand) {
      const name = command.input.TableName ?? "";
      calls.push(`DeleteTable:${name}`);
      if (!live.delete(name)) throw notFound(name);
      deleted.push(name);
      return { TableDescription: { TableName: name } };
    }
    calls.push("unexpected");
    throw new Error("fakeTableClient: unexpected command");
  };

  return {
    client: { send, destroy: () => undefined } as unknown as DynamoDBClient,
    calls,
    deleted,
  };
}
