import "server-only";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  AccountMetaSchema,
  ACCOUNTS_GSI1PK,
  GSI1_NAME,
  META_SK,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
  UpdateAccountPatchSchema,
  accountPk,
  accountRegistrySk,
  deptPk,
} from "@llm-usage-lens/shared";
import type {
  AccountMeta,
  CreateAccountInput,
  UpdateAccountPatch,
} from "@llm-usage-lens/shared";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";

// Source: docs/specs/2026-05-15-data-model.md — "Entity: AccountMeta" access
// patterns; Rule 20.6 (paginate), Rule 60.17 (parse failures propagate).

export async function getAccountMeta(
  accountId: string,
): Promise<AccountMeta | null> {
  const { Item } = await getDocumentClient().send(
    new GetCommand({
      TableName: getTableName(),
      Key: { PK: accountPk(accountId), SK: META_SK },
    }),
  );
  return Item ? AccountMetaSchema.parse(Item) : null;
}

// PB-D5: the marker is read on every call, never cached in the module.
async function registryMigrated(): Promise<boolean> {
  const { Item } = await getDocumentClient().send(
    new GetCommand({
      TableName: getTableName(),
      Key: { PK: SYSTEM_PK, SK: MIGRATION_ACCOUNT_REGISTRY_SK },
    }),
  );
  return Boolean(Item);
}

async function scanAccounts(): Promise<AccountMeta[]> {
  const accounts: AccountMeta[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new ScanCommand({
        TableName: getTableName(),
        FilterExpression: "begins_with(PK, :acct) AND SK = :meta",
        ExpressionAttributeValues: { ":acct": "ACCT#", ":meta": META_SK },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      accounts.push(AccountMetaSchema.parse(item));
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return accounts;
}

async function queryRegistry(departmentId?: string): Promise<AccountMeta[]> {
  const accounts: AccountMeta[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression:
          departmentId === undefined
            ? "gsi1pk = :pk"
            : "gsi1pk = :pk AND begins_with(gsi1sk, :dept)",
        ExpressionAttributeValues:
          departmentId === undefined
            ? { ":pk": ACCOUNTS_GSI1PK }
            : { ":pk": ACCOUNTS_GSI1PK, ":dept": `${deptPk(departmentId)}#` },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      accounts.push(AccountMetaSchema.parse(item));
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  // A department id containing "#" shares the begins_with prefix (T-P1B2).
  return departmentId === undefined
    ? accounts
    : accounts.filter((a) => a.departmentId === departmentId);
}

export async function getAllAccounts(): Promise<AccountMeta[]> {
  return (await registryMigrated()) ? queryRegistry() : scanAccounts();
}

export async function getAccountsByDepartment(
  departmentId: string,
): Promise<AccountMeta[]> {
  if (await registryMigrated()) return queryRegistry(departmentId);
  return (await scanAccounts()).filter((a) => a.departmentId === departmentId);
}

export async function createAccount(
  input: CreateAccountInput,
): Promise<AccountMeta> {
  const now = new Date().toISOString();
  const account = AccountMetaSchema.parse({
    ...input,
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  await getDocumentClient().send(
    new PutCommand({
      TableName: getTableName(),
      Item: {
        ...account,
        PK: accountPk(account.accountId),
        SK: META_SK,
        gsi1pk: ACCOUNTS_GSI1PK,
        gsi1sk: accountRegistrySk(account.departmentId, account.accountId),
      },
      ConditionExpression: "attribute_not_exists(PK)",
    }),
  );
  return account;
}

async function updateExisting(
  accountId: string,
  fields: Record<string, unknown>,
): Promise<AccountMeta | null> {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  Object.entries({ ...fields, updatedAt: new Date().toISOString() }).forEach(
    ([key, value], i) => {
      names[`#f${i}`] = key;
      values[`:v${i}`] = value;
      sets.push(`#f${i} = :v${i}`);
    },
  );
  if (typeof fields.departmentId === "string") {
    names["#g"] = "gsi1pk";
    values[":g"] = ACCOUNTS_GSI1PK;
    names["#s"] = "gsi1sk";
    values[":s"] = accountRegistrySk(fields.departmentId, accountId);
    sets.push("#g = :g", "#s = :s");
  }
  try {
    const { Attributes } = await getDocumentClient().send(
      new UpdateCommand({
        TableName: getTableName(),
        Key: { PK: accountPk(accountId), SK: META_SK },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: "ALL_NEW",
      }),
    );
    return AccountMetaSchema.parse(Attributes);
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return null;
    throw error;
  }
}

export async function updateAccount(
  accountId: string,
  patch: UpdateAccountPatch,
): Promise<AccountMeta | null> {
  return updateExisting(accountId, UpdateAccountPatchSchema.parse(patch));
}

export async function deactivateAccount(
  accountId: string,
): Promise<AccountMeta | null> {
  return updateExisting(accountId, { active: false });
}
