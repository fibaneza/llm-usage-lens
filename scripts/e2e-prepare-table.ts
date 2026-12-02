import { pathToFileURL } from "node:url";

import {
  DeleteTableCommand,
  ResourceNotFoundException,
  waitUntilTableNotExists,
} from "@aws-sdk/client-dynamodb";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { TABLE_NAME_DEFAULT } from "@llm-usage-lens/shared";

import { E2E_TABLE } from "../apps/dashboard/e2e/support/constants";
import {
  APPTEAMS_GSI1PK,
  META_SK,
  OWNER_SK,
  appTeamGsi1sk,
  appTeamNamePk,
  appTeamPk,
} from "../apps/dashboard/lib/data/access/keys";
import { createTable } from "./create-table";
import {
  DEFAULT_ENDPOINT,
  createScriptClient,
  createScriptDocClient,
  isLocalEndpoint,
  log,
} from "./lib/dynamodb-local";
import { seedTable } from "./lib/run-seed";

// Testing guide - E2E table (unit ET1): ET-D2 (delete, create, default seed),
// ET-D4 (guards). Run by `scripts/e2e-lock.mjs --prepare` inside the e2e lock.

// The created team of `scripts/seed.ts` (which runs on import, so it is
// repeated here): the e2e specs read it, and `pnpm db:seed` writes it.
const CREATED_TEAM = {
  teamId: "appteam-00000000-0000-4000-8000-000000000001",
  name: "Platform Guild",
  departmentId: "dept-engineering",
  departmentName: "Engineering",
  createdBy: "seed",
  createdAt: "2026-01-01T00:00:00.000Z",
  version: 1,
};

export type PrepareOptions = {
  endpoint: string;
  tableName: string;
  allowedTable?: string;
  client?: DynamoDBClient;
};

export function e2ePrepareTarget(
  env: Readonly<Record<string, string | undefined>>,
): { endpoint: string; tableName: string } {
  return {
    endpoint: env.DYNAMODB_ENDPOINT ?? DEFAULT_ENDPOINT,
    tableName: E2E_TABLE,
  };
}

function assertAllowed(opts: PrepareOptions): void {
  const allowed = opts.allowedTable ?? E2E_TABLE;
  if (!isLocalEndpoint(opts.endpoint)) {
    throw new Error(
      `Refusing to prepare the e2e table at non-local endpoint "${opts.endpoint}": DynamoDB Local only.`,
    );
  }
  if (opts.tableName === TABLE_NAME_DEFAULT) {
    throw new Error(
      `Refusing to touch the default table "${TABLE_NAME_DEFAULT}": e2e prepares only its own table.`,
    );
  }
  if (opts.tableName !== allowed) {
    throw new Error(
      `Refusing to prepare "${opts.tableName}": only "${allowed}" may be deleted and recreated.`,
    );
  }
}

export async function prepareE2eTable(opts: PrepareOptions): Promise<void> {
  assertAllowed(opts);
  const client =
    opts.client ??
    createScriptClient({
      endpoint: opts.endpoint,
      region: process.env.AWS_REGION ?? "us-east-1",
      tableName: opts.tableName,
    });
  try {
    try {
      await client.send(new DeleteTableCommand({ TableName: opts.tableName }));
      await waitUntilTableNotExists(
        { client, maxWaitTime: 30 },
        { TableName: opts.tableName },
      );
    } catch (error) {
      if (!(error instanceof ResourceNotFoundException)) throw error;
    }
    await createTable(client, opts.tableName);
    const doc = createScriptDocClient(client);
    await seedTable(doc, opts.tableName, "default", new Date(), {
      reset: false,
    });
    await doc.send(
      new PutCommand({
        TableName: opts.tableName,
        Item: {
          PK: appTeamPk(CREATED_TEAM.teamId),
          SK: META_SK,
          gsi1pk: APPTEAMS_GSI1PK,
          gsi1sk: appTeamGsi1sk(CREATED_TEAM.teamId),
          ...CREATED_TEAM,
        },
      }),
    );
    await doc.send(
      new PutCommand({
        TableName: opts.tableName,
        Item: {
          PK: appTeamNamePk(CREATED_TEAM.name),
          SK: OWNER_SK,
          teamId: CREATED_TEAM.teamId,
        },
      }),
    );
    log(`Prepared e2e table ${opts.tableName} at ${opts.endpoint}`);
  } finally {
    if (!opts.client) client.destroy();
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  prepareE2eTable(e2ePrepareTarget(process.env)).catch((error: unknown) => {
    process.stderr.write(
      `e2e-prepare-table failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
