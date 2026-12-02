import "server-only";

import { randomUUID } from "node:crypto";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  AppTeamSchema,
  GSI1_NAME,
  appTeamNameKey,
} from "@llm-usage-lens/shared";
import type { AppTeam } from "@llm-usage-lens/shared";

import { LITELLM_TEAMLINK_META_SK, teamLinkPk } from "@/lib/data/litellm/keys";
import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import {
  APPTEAMS_GSI1PK,
  GROUPMAPS_GSI1PK,
  META_SK,
  OWNER_SK,
  adminsGsi1pk,
  appTeamGsi1sk,
  appTeamNamePk,
  appTeamPk,
  membersGsi1pk,
  visibilityPk,
} from "./keys";
import type { AccessResult, AuditContext } from "./result";
import { commitAudited, getItem } from "./store";

// DP-D6: a new department adds departmentCreated, its id and its name to the
// audit snapshot; an existing one adds nothing.
const departmentAudit = (input: {
  departmentId: string;
  departmentName: string;
  departmentCreated?: boolean;
}): Record<string, string | boolean> =>
  input.departmentCreated
    ? {
        departmentCreated: true,
        departmentId: input.departmentId,
        departmentName: input.departmentName,
      }
    : {};

// Source: docs/specs/2026-05-15-data-model.md — "Entity: AppTeam";
// docs/specs/2026-11-10-access-control.md — "Created app teams".
export async function createAppTeam(
  input: {
    name: string;
    departmentId: string;
    departmentName: string;
    departmentCreated?: boolean;
  },
  ctx: AuditContext,
): Promise<AccessResult<AppTeam>> {
  const name = input.name.trim();
  const value: AppTeam = {
    teamId: `appteam-${randomUUID()}`,
    name,
    departmentId: input.departmentId,
    departmentName: input.departmentName,
    createdBy: ctx.actor,
    createdAt: ctx.now.toISOString(),
    version: 1,
  };
  const result = await commitAudited({
    items: [
      {
        Put: {
          TableName: getTableName(),
          Item: {
            PK: appTeamPk(value.teamId),
            SK: META_SK,
            gsi1pk: APPTEAMS_GSI1PK,
            gsi1sk: appTeamGsi1sk(value.teamId),
            ...value,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      {
        Put: {
          TableName: getTableName(),
          Item: {
            PK: appTeamNamePk(name),
            SK: OWNER_SK,
            teamId: value.teamId,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
    audit: {
      action: "appteam.create",
      target: { type: "team", id: value.teamId },
      teamId: value.teamId,
      after: {
        teamId: value.teamId,
        version: value.version,
        ...departmentAudit(input),
      },
    },
    ctx,
  });
  return result.ok ? { ok: true, value } : result;
}

// Source: docs/specs/2026-11-10-access-control.md - "Edit a created team"
// (unit TP1). One transaction: the versioned META update, the name-claim move
// when the name key changes, and the audit item.
export async function updateAppTeam(
  teamId: string,
  input: {
    name: string;
    departmentId: string;
    departmentName: string;
    departmentCreated?: boolean;
    version: number;
  },
  ctx: AuditContext,
): Promise<AccessResult<AppTeam>> {
  const current = await getAppTeam(teamId);
  if (!current) return { ok: false, code: "NOT_FOUND" };
  const name = input.name.trim();
  const value: AppTeam = {
    ...current,
    name,
    departmentId: input.departmentId,
    departmentName: input.departmentName,
    version: input.version + 1,
  };
  const renamed = appTeamNameKey(current.name) !== appTeamNameKey(name);
  const result = await commitAudited({
    items: [
      {
        Update: {
          TableName: getTableName(),
          Key: { PK: appTeamPk(teamId), SK: META_SK },
          UpdateExpression:
            "SET #n = :n, departmentId = :d, departmentName = :dn, version = :next",
          ConditionExpression: "version = :v",
          ExpressionAttributeNames: { "#n": "name" },
          ExpressionAttributeValues: {
            ":n": name,
            ":d": value.departmentId,
            ":dn": value.departmentName,
            ":v": input.version,
            ":next": value.version,
          },
        },
      },
      ...(renamed
        ? [
            {
              Delete: {
                TableName: getTableName(),
                Key: { PK: appTeamNamePk(current.name), SK: OWNER_SK },
                ConditionExpression: "teamId = :t",
                ExpressionAttributeValues: { ":t": teamId },
              },
            },
            {
              Put: {
                TableName: getTableName(),
                Item: { PK: appTeamNamePk(name), SK: OWNER_SK, teamId },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
          ]
        : []),
    ],
    audit: {
      action: "appteam.update",
      target: { type: "team", id: teamId },
      teamId,
      before: { name: current.name, departmentId: current.departmentId },
      after: {
        name: value.name,
        departmentId: value.departmentId,
        ...departmentAudit(input),
      },
    },
    ctx,
  });
  return result.ok ? { ok: true, value } : result;
}

async function countGsiItems(
  gsi1pk: string,
  prefix: "IDENT#" | "PENDING#",
): Promise<number> {
  let count = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk AND begins_with(gsi1sk, :sk)",
        ExpressionAttributeValues: { ":pk": gsi1pk, ":sk": prefix },
        Select: "COUNT",
        ExclusiveStartKey: startKey,
      }),
    );
    count += page.Count ?? 0;
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return count;
}

async function countGroupMappings(teamId: string): Promise<number> {
  let count = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk",
        ExpressionAttributeValues: { ":pk": GROUPMAPS_GSI1PK },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const target = item.target as { type?: string; id?: string } | undefined;
      if (target?.type === "team" && target.id === teamId) count += 1;
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return count;
}

const plural = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

// What still hangs on the team, as "2 members, 1 pending invite"; empty when
// the team may go.
async function describeLeftovers(teamId: string): Promise<string> {
  const [members, memberInvites, admins, adminInvites, link, mappings] =
    await Promise.all([
      countGsiItems(membersGsi1pk(teamId), "IDENT#"),
      countGsiItems(membersGsi1pk(teamId), "PENDING#"),
      countGsiItems(adminsGsi1pk("team", teamId), "IDENT#"),
      countGsiItems(adminsGsi1pk("team", teamId), "PENDING#"),
      getItem(teamLinkPk(teamId), LITELLM_TEAMLINK_META_SK),
      countGroupMappings(teamId),
    ]);
  const invites = memberInvites + adminInvites;
  return [
    members > 0 ? plural(members, "member", "members") : null,
    invites > 0 ? plural(invites, "pending invite", "pending invites") : null,
    admins > 0 ? plural(admins, "team admin", "team admins") : null,
    link ? "a LiteLLM team link" : null,
    mappings > 0 ? plural(mappings, "group mapping", "group mappings") : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
}

// Agent decision 2026-12-01 (Access Control - Delete a created team): a team
// that gained an item in the last 10 seconds is not deleted.
const SETTLE_WINDOW_MS = 10_000;

async function readLastAddedAt(teamId: string): Promise<string | undefined> {
  const res = await getDocumentClient().send(
    new GetCommand({
      TableName: getTableName(),
      Key: { PK: appTeamPk(teamId), SK: META_SK },
      ConsistentRead: true,
    }),
  );
  const value = res.Item?.lastAddedAt;
  return typeof value === "string" ? value : undefined;
}

const setDeleting = (teamId: string, version: number | null) =>
  getDocumentClient().send(
    new UpdateCommand({
      TableName: getTableName(),
      Key: { PK: appTeamPk(teamId), SK: META_SK },
      UpdateExpression:
        version === null ? "REMOVE deleting" : "SET deleting = :true",
      ConditionExpression:
        version === null ? "attribute_exists(PK)" : "version = :v",
      ...(version === null
        ? {}
        : { ExpressionAttributeValues: { ":true": true, ":v": version } }),
    }),
  );

// The team may already be gone when a failed delete clears its mark.
async function clearDeleting(teamId: string): Promise<void> {
  try {
    await setDeleting(teamId, null);
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
  }
}

// Source: docs/specs/2026-11-10-access-control.md - "Delete a created team"
// (unit TD1). The team item is marked `deleting` first, on its version; every
// write that adds an item to the team checks the mark (team-guard.ts), so what
// is read next cannot grow. A non-empty team has its mark cleared and answers
// TEAM_NOT_EMPTY; an empty one goes in one transaction with its name
// reservation and visibility item. Nothing here reaches LiteLLM.
export async function deleteAppTeam(
  teamId: string,
  input: { version: number },
  ctx: AuditContext,
): Promise<AccessResult<void>> {
  const current = await getAppTeam(teamId);
  if (!current) return { ok: false, code: "NOT_FOUND" };
  if (current.version !== input.version) return { ok: false, code: "CONFLICT" };
  try {
    await setDeleting(teamId, input.version);
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return { ok: false, code: "CONFLICT" };
    }
    throw error;
  }
  let leftovers: string;
  try {
    leftovers = await describeLeftovers(teamId);
  } catch (error) {
    await clearDeleting(teamId);
    throw error;
  }
  if (leftovers) {
    await clearDeleting(teamId);
    return { ok: false, code: "TEAM_NOT_EMPTY", message: leftovers };
  }
  let lastAddedAt: string | undefined;
  try {
    lastAddedAt = await readLastAddedAt(teamId);
  } catch (error) {
    await clearDeleting(teamId);
    throw error;
  }
  if (
    lastAddedAt !== undefined &&
    ctx.now.getTime() - Date.parse(lastAddedAt) < SETTLE_WINDOW_MS
  ) {
    await clearDeleting(teamId);
    return {
      ok: false,
      code: "CONFLICT",
      message: "The team changed a moment ago. Try again.",
    };
  }
  const result = await commitAudited({
    items: [
      {
        Delete: {
          TableName: getTableName(),
          Key: { PK: appTeamPk(teamId), SK: META_SK },
          ConditionExpression: "version = :v AND deleting = :true",
          ExpressionAttributeValues: { ":v": input.version, ":true": true },
        },
      },
      {
        Delete: {
          TableName: getTableName(),
          Key: { PK: appTeamNamePk(current.name), SK: OWNER_SK },
          ConditionExpression: "teamId = :t",
          ExpressionAttributeValues: { ":t": teamId },
        },
      },
      {
        Delete: {
          TableName: getTableName(),
          Key: { PK: visibilityPk("team", teamId), SK: META_SK },
        },
      },
    ],
    audit: {
      action: "appteam.delete",
      target: { type: "team", id: teamId },
      teamId,
      before: { name: current.name, departmentId: current.departmentId },
    },
    ctx,
  }).catch(async (error: unknown) => {
    await clearDeleting(teamId);
    throw error;
  });
  if (!result.ok) {
    await clearDeleting(teamId);
    return result;
  }
  return { ok: true, value: undefined };
}

export async function listAppTeams(): Promise<AppTeam[]> {
  const teams: AppTeam[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk",
        ExpressionAttributeValues: { ":pk": APPTEAMS_GSI1PK },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) teams.push(AppTeamSchema.parse(item));
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return teams;
}

export async function getAppTeam(teamId: string): Promise<AppTeam | null> {
  const item = await getItem(appTeamPk(teamId), META_SK);
  return item ? AppTeamSchema.parse(item) : null;
}

export async function hasAppTeamName(name: string): Promise<boolean> {
  return (await getItem(appTeamNamePk(name), OWNER_SK)) !== null;
}
