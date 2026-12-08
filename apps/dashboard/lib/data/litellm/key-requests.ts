import "server-only";

import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  GSI1_NAME,
  KEY_REQUEST_DEFAULT_MAX_EXPIRY_DAYS,
  KEY_REQUEST_EXPIRY_MS,
  KEY_REQUEST_MAX_OPEN,
  KEY_REQUEST_REVEAL_WINDOW_MS,
  KeyRequestSchema,
  auditCategory,
} from "@llm-usage-lens/shared";
import type {
  AuditRecord,
  CreateKeyRequestInput,
  KeyRequest,
  KeyRequestView,
} from "@llm-usage-lens/shared";
import { randomUUID } from "node:crypto";

import { isMatrixWriter } from "@/lib/auth/write-policy";
import type { WriteActor } from "@/lib/auth/write-policy";
import { INTERNAL_AUDITOR_ROLE } from "@/lib/auth/roles";
import { listTeamDirectory } from "@/lib/api/team-directory";
import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { appendAuditRecord } from "../access/audit";
import type { TransactItem } from "../access/audit";
import { deliverAuditLine } from "../access/audit-delivery";
import { decodeCursor, encodeCursor } from "../access/cursor";
import { personNamesOf } from "../access/identities";
import type { PersonNames } from "../access/identities";
import type { AccessResult, AuditContext, Page } from "../access/result";
import { commitAudited, getItem } from "../access/store";

import {
  LITELLM_KEYREQ_META_SK,
  LITELLM_KEYREQ_OPEN_SK,
  keyReqGsi1sk,
  keyReqOpenPk,
  keyReqPk,
  keyReqsGsi1pk,
} from "./keys";
import { getOperationToggles } from "./toggles";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" (flow 1, 4, 5,
// 6, 7), "Data model additions" (KeyRequest), "L7 parameters"; threats LT39,
// LT42, LT44. Read per request, never cached (Rule 60.10). No item, audit
// record or return value here ever holds a key value (LT39): the reveal route
// keeps the value in its one response.

const DAY_MS = 86_400_000;
const REQUEST_TTL_DAYS = 90;
const SLOT_GRACE_SECONDS = 86_400;
const LIST_LIMIT = 50;
const OWN_LIMIT = 50;
// Re-reads of the open counter before a create gives up on a lost race.
const MAX_CREATE_ATTEMPTS = 8;

const SLOT_SK_PREFIX = `${LITELLM_KEYREQ_OPEN_SK}#`;
const REQUEST_KEYS = Object.keys(KeyRequestSchema.shape);

function toRequest(item: Record<string, unknown>): KeyRequest {
  const picked: Record<string, unknown> = {};
  for (const key of REQUEST_KEYS) {
    if (item[key] !== undefined) picked[key] = item[key];
  }
  return KeyRequestSchema.parse(picked);
}

const epochSeconds = (iso: string, plusMs = 0) =>
  Math.floor((Date.parse(iso) + plusMs) / 1000);

function requestItem(r: KeyRequest) {
  return {
    PK: keyReqPk(r.requestId),
    SK: LITELLM_KEYREQ_META_SK,
    gsi1pk: keyReqsGsi1pk(r.teamId),
    gsi1sk: keyReqGsi1sk(r.status, r.createdAt),
    ...r,
    expiresAt: epochSeconds(r.createdAt, REQUEST_TTL_DAYS * DAY_MS),
  };
}

const requestKey = (requestId: string) => ({
  PK: keyReqPk(requestId),
  SK: LITELLM_KEYREQ_META_SK,
});

// Flow 6: expiry is computed on read. A request left in `revealing` reads as
// revealed with no token id: it can never be revealed again (flow 5).
function effective(r: KeyRequest, now: Date): KeyRequest {
  const at = now.getTime();
  switch (r.status) {
    case "pending":
      return Date.parse(r.requestExpiresAt) <= at
        ? { ...r, status: "expired" }
        : r;
    case "approved": {
      const due = r.revealExpiresAt ? Date.parse(r.revealExpiresAt) : 0;
      return due <= at ? { ...r, status: "expired" } : r;
    }
    case "revealing": {
      const revealed: KeyRequest = { ...r, status: "revealed" };
      delete revealed.tokenId;
      return revealed;
    }
    default:
      return r;
  }
}

async function readRequest(requestId: string): Promise<KeyRequest | null> {
  const item = await getItem(keyReqPk(requestId), LITELLM_KEYREQ_META_SK);
  return item ? toRequest(item) : null;
}

export async function getKeyRequest(
  requestId: string,
  now: Date = new Date(),
): Promise<KeyRequest | null> {
  const request = await readRequest(requestId);
  return request ? effective(request, now) : null;
}

// ---- the per-person open counter (LT44) -------------------------------------
//
// `LITELLM#KEYREQOPEN#{oid}` holds one guard item (`OPEN`, a version) and one
// slot per open request (`OPEN#{requestId}`, with the instant it stops being
// open). A create reads both, refuses at 3 live slots, and writes its request,
// its slot and a version bump in one transaction conditioned on the version it
// read, so concurrent creates cannot both take the last slot. A slot frees by
// being deleted (reject, completed reveal) or by passing its expiry, with no
// read needed.

function slotItem(oid: string, requestId: string, until: string) {
  return {
    PK: keyReqOpenPk(oid),
    SK: `${SLOT_SK_PREFIX}${requestId}`,
    requestId,
    slotExpiresAt: until,
    expiresAt: epochSeconds(until) + SLOT_GRACE_SECONDS,
  };
}

const slotPut = (
  oid: string,
  requestId: string,
  until: string,
): TransactItem => ({
  Put: { TableName: getTableName(), Item: slotItem(oid, requestId, until) },
});

const slotDelete = (oid: string, requestId: string): TransactItem => ({
  Delete: {
    TableName: getTableName(),
    Key: { PK: keyReqOpenPk(oid), SK: `${SLOT_SK_PREFIX}${requestId}` },
  },
});

async function readOpenCounter(
  oid: string,
  nowIso: string,
): Promise<{ version: number | null; live: number }> {
  let version: number | null = null;
  let live = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const res = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        ConsistentRead: true,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": keyReqOpenPk(oid) },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of res.Items ?? []) {
      if (item.SK === LITELLM_KEYREQ_OPEN_SK) {
        version = Number(item.version);
      } else if (
        typeof item.slotExpiresAt === "string" &&
        item.slotExpiresAt > nowIso
      ) {
        live += 1;
      }
    }
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  return { version, live };
}

function guardUpdate(oid: string, version: number | null): TransactItem {
  return {
    Update: {
      TableName: getTableName(),
      Key: { PK: keyReqOpenPk(oid), SK: LITELLM_KEYREQ_OPEN_SK },
      UpdateExpression: "ADD #v :one",
      ConditionExpression:
        version === null ? "attribute_not_exists(PK)" : "#v = :cur",
      ExpressionAttributeNames: { "#v": "version" },
      ExpressionAttributeValues:
        version === null ? { ":one": 1 } : { ":one": 1, ":cur": version },
    },
  };
}

// ---- writes -----------------------------------------------------------------

export async function createKeyRequest(
  input: CreateKeyRequestInput & { requesterOid: string },
  ctx: AuditContext,
): Promise<AccessResult<KeyRequest>> {
  const nowIso = ctx.now.toISOString();
  const request: KeyRequest = KeyRequestSchema.parse({
    ...input,
    requestId: randomUUID(),
    status: "pending",
    createdAt: nowIso,
    requestExpiresAt: new Date(
      ctx.now.getTime() + KEY_REQUEST_EXPIRY_MS,
    ).toISOString(),
    version: 1,
  });
  for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
    const { version, live } = await readOpenCounter(
      request.requesterOid,
      nowIso,
    );
    if (live >= KEY_REQUEST_MAX_OPEN) return { ok: false, code: "CONFLICT" };
    const result = await commitAudited({
      items: [
        {
          Put: {
            TableName: getTableName(),
            Item: requestItem(request),
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        guardUpdate(request.requesterOid, version),
        slotPut(
          request.requesterOid,
          request.requestId,
          request.requestExpiresAt,
        ),
      ],
      audit: {
        action: "litellm.keyrequest.create",
        target: { type: "key-request", id: request.requestId },
        teamId: request.teamId,
        after: { oid: request.requesterOid, teamId: request.teamId },
      },
      ctx,
    });
    if (result.ok) return { ok: true, value: request };
    if (result.code !== "CONFLICT") return result;
  }
  return { ok: false, code: "CONFLICT" };
}

type Decision = {
  to: "approved" | "rejected";
  decidedBy: string;
  decidedAt: string;
  revealExpiresAt?: string;
  rejectReason?: string;
};

// One conditional write pending -> decided; a stale copy or an expired request
// loses the condition (CONFLICT).
function decisionItem(r: KeyRequest, d: Decision): TransactItem {
  const sets = [
    "#s = :to",
    "gsi1sk = :g",
    "decidedBy = :by",
    "decidedAt = :at",
  ];
  const values: Record<string, unknown> = {
    ":from": "pending",
    ":to": d.to,
    ":g": keyReqGsi1sk(d.to, r.createdAt),
    ":by": d.decidedBy,
    ":at": d.decidedAt,
    ":one": 1,
    ":now": d.decidedAt,
  };
  if (d.revealExpiresAt !== undefined) {
    sets.push("revealExpiresAt = :re");
    values[":re"] = d.revealExpiresAt;
  }
  if (d.rejectReason !== undefined) {
    sets.push("rejectReason = :rr");
    values[":rr"] = d.rejectReason;
  }
  return {
    Update: {
      TableName: getTableName(),
      Key: requestKey(r.requestId),
      UpdateExpression: `SET ${sets.join(", ")} ADD version :one`,
      ConditionExpression: "#s = :from AND requestExpiresAt > :now",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: values,
    },
  };
}

function decided(r: KeyRequest, d: Decision): KeyRequest {
  return {
    ...r,
    status: d.to,
    version: r.version + 1,
    decidedBy: d.decidedBy,
    decidedAt: d.decidedAt,
    ...(d.revealExpiresAt !== undefined
      ? { revealExpiresAt: d.revealExpiresAt }
      : {}),
    ...(d.rejectReason !== undefined ? { rejectReason: d.rejectReason } : {}),
  };
}

export async function approveKeyRequest(
  request: KeyRequest,
  deciderOid: string,
  ctx: AuditContext,
): Promise<AccessResult<KeyRequest>> {
  const decision: Decision = {
    to: "approved",
    decidedBy: deciderOid,
    decidedAt: ctx.now.toISOString(),
    revealExpiresAt: new Date(
      ctx.now.getTime() + KEY_REQUEST_REVEAL_WINDOW_MS,
    ).toISOString(),
  };
  const result = await commitAudited({
    items: [
      decisionItem(request, decision),
      // An approved request stays open until its reveal window ends.
      slotPut(
        request.requesterOid,
        request.requestId,
        decision.revealExpiresAt ?? decision.decidedAt,
      ),
    ],
    audit: {
      action: "litellm.keyrequest.approve",
      target: { type: "key-request", id: request.requestId },
      teamId: request.teamId,
      after: { oid: request.requesterOid, teamId: request.teamId },
    },
    ctx,
  });
  return result.ok ? { ok: true, value: decided(request, decision) } : result;
}

export async function rejectKeyRequest(
  request: KeyRequest,
  deciderOid: string,
  reason: string | undefined,
  ctx: AuditContext,
): Promise<AccessResult<KeyRequest>> {
  const decision: Decision = {
    to: "rejected",
    decidedBy: deciderOid,
    decidedAt: ctx.now.toISOString(),
    ...(reason !== undefined ? { rejectReason: reason } : {}),
  };
  const result = await commitAudited({
    items: [
      decisionItem(request, decision),
      slotDelete(request.requesterOid, request.requestId),
    ],
    audit: {
      action: "litellm.keyrequest.reject",
      target: { type: "key-request", id: request.requestId },
      teamId: request.teamId,
      after: { oid: request.requesterOid, teamId: request.teamId },
    },
    ctx,
  });
  return result.ok ? { ok: true, value: decided(request, decision) } : result;
}

// approved -> revealing: conditional on the status alone, so two reveals create
// one key (LT42); the instant must be inside the reveal window.
export async function beginReveal(
  request: KeyRequest,
  now: Date,
): Promise<AccessResult<KeyRequest>> {
  try {
    const res = await getDocumentClient().send(
      new UpdateCommand({
        TableName: getTableName(),
        Key: requestKey(request.requestId),
        UpdateExpression: "SET #s = :to, gsi1sk = :g ADD version :one",
        ConditionExpression: "#s = :from AND revealExpiresAt > :now",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: {
          ":from": "approved",
          ":to": "revealing",
          ":g": keyReqGsi1sk("revealing", request.createdAt),
          ":one": 1,
          ":now": now.toISOString(),
        },
        ReturnValues: "ALL_NEW",
      }),
    );
    return { ok: true, value: toRequest(res.Attributes ?? {}) };
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return { ok: false, code: "CONFLICT" };
    }
    throw error;
  }
}

// revealing -> approved after LiteLLM refused the key (flow 5).
export async function abortReveal(request: KeyRequest): Promise<void> {
  await getDocumentClient().send(
    new UpdateCommand({
      TableName: getTableName(),
      Key: requestKey(request.requestId),
      UpdateExpression: "SET #s = :to, gsi1sk = :g ADD version :one",
      ConditionExpression: "#s = :from",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":from": "revealing",
        ":to": "approved",
        ":g": keyReqGsi1sk("approved", request.createdAt),
        ":one": 1,
      },
    }),
  );
}

// revealing -> revealed with the token id, the freed slot and the audit record
// in one transaction. The key already exists in LiteLLM by now: a failed write
// throws, and the request stays `revealing` (fail closed).
export async function completeReveal(
  args: { request: KeyRequest; tokenId: string },
  ctx: AuditContext,
): Promise<KeyRequest> {
  const { request, tokenId } = args;
  const result = await commitAudited({
    items: [
      {
        Update: {
          TableName: getTableName(),
          Key: requestKey(request.requestId),
          UpdateExpression:
            "SET #s = :to, gsi1sk = :g, tokenId = :t ADD version :one",
          ConditionExpression: "#s = :from",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: {
            ":from": "revealing",
            ":to": "revealed",
            ":g": keyReqGsi1sk("revealed", request.createdAt),
            ":t": tokenId,
            ":one": 1,
          },
        },
      },
      slotDelete(request.requesterOid, request.requestId),
    ],
    audit: {
      action: "litellm.keyrequest.reveal",
      target: { type: "key-request", id: request.requestId },
      teamId: request.teamId,
      after: { oid: request.requesterOid, tokenIds: [tokenId] },
    },
    ctx,
  });
  if (!result.ok) {
    throw new Error(
      `a key was issued but its request could not be completed: ${result.code}`,
    );
  }
  return {
    ...request,
    status: "revealed",
    tokenId,
    version: request.version + 1,
  };
}

// The `failed` record of a reveal whose key call did not succeed (flow 5, 7).
export async function recordRevealFailed(
  request: KeyRequest,
  ctx: AuditContext,
): Promise<void> {
  const record: AuditRecord = {
    actor: ctx.actor,
    action: "litellm.keyrequest.reveal",
    category: auditCategory("litellm.keyrequest.reveal", "failed"),
    result: "failed",
    timestamp: ctx.now.toISOString(),
    requestId: ctx.requestId,
    teamId: request.teamId,
    target: { type: "key-request", id: request.requestId },
  };
  await appendAuditRecord(record, ctx.sequence.next);
  ctx.sequence.next += 1;
  await deliverAuditLine(record);
}

// ---- reads ------------------------------------------------------------------

export async function listTeamKeyRequests(
  teamId: string,
  options: {
    status: "open" | "all";
    cursorSecret: string;
    cursor?: string;
    now?: Date;
  },
): Promise<AccessResult<Page<KeyRequest>>> {
  const partition = keyReqsGsi1pk(teamId);
  const prefix = options.status === "open" ? "pending#" : undefined;
  let startKey: Record<string, string> | undefined;
  if (options.cursor !== undefined) {
    const decoded = decodeCursor(options.cursor, options.cursorSecret);
    if (
      !decoded.ok ||
      decoded.value.gsi1pk !== partition ||
      (prefix !== undefined && !decoded.value.gsi1sk?.startsWith(prefix))
    ) {
      return { ok: false, code: "BAD_CURSOR" };
    }
    startKey = decoded.value;
  }
  const res = await getDocumentClient().send(
    new QueryCommand({
      TableName: getTableName(),
      IndexName: GSI1_NAME,
      KeyConditionExpression: prefix
        ? "gsi1pk = :pk AND begins_with(gsi1sk, :sk)"
        : "gsi1pk = :pk",
      ExpressionAttributeValues: {
        ":pk": partition,
        ...(prefix ? { ":sk": prefix } : {}),
      },
      ScanIndexForward: true,
      Limit: LIST_LIMIT,
      ExclusiveStartKey: startKey,
    }),
  );
  const now = options.now ?? new Date();
  const items: KeyRequest[] = [];
  for (const item of res.Items ?? []) {
    const request = effective(toRequest(item), now);
    if (options.status === "open" && request.status !== "pending") continue;
    items.push(request);
  }
  const last = res.LastEvaluatedKey;
  if (!last) return { ok: true, value: { items } };
  const key: Record<string, string> = {};
  for (const [k, v] of Object.entries(last)) {
    if (typeof v !== "string") throw new Error(`non-string key attribute ${k}`);
    key[k] = v;
  }
  return {
    ok: true,
    value: { items, cursor: encodeCursor(key, options.cursorSecret) },
  };
}

// The caller's own requests in every state, newest first: the team partition
// filtered to the requester (a person belongs to one team, and a reveal needs
// that membership anyway).
export async function listOwnKeyRequests(
  oid: string,
  teamId: string,
  now: Date = new Date(),
): Promise<KeyRequest[]> {
  const found: KeyRequest[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const res = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk",
        FilterExpression: "requesterOid = :oid",
        ExpressionAttributeValues: {
          ":pk": keyReqsGsi1pk(teamId),
          ":oid": oid,
        },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of res.Items ?? []) {
      found.push(effective(toRequest(item), now));
    }
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  return found
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, OWN_LIMIT);
}

const personOf = (oid: string, names: Map<string, PersonNames>) => ({
  oid,
  displayName: names.get(oid)?.displayName ?? null,
  email: names.get(oid)?.email ?? null,
});

export async function toKeyRequestViews(
  requests: readonly KeyRequest[],
): Promise<KeyRequestView[]> {
  if (requests.length === 0) return [];
  const [names, teams] = await Promise.all([
    personNamesOf(
      requests.flatMap((r) =>
        r.decidedBy ? [r.requesterOid, r.decidedBy] : [r.requesterOid],
      ),
    ),
    listTeamDirectory(),
  ]);
  const teamNames = new Map(teams.map((t) => [t.teamId, t.teamName]));
  return requests.map((r) => ({
    id: r.requestId,
    teamId: r.teamId,
    teamName: teamNames.get(r.teamId) ?? null,
    requester: personOf(r.requesterOid, names),
    models: r.models,
    maxBudget: r.maxBudget ?? null,
    budgetDuration: r.budgetDuration ?? null,
    rpmLimit: r.rpmLimit ?? null,
    tpmLimit: r.tpmLimit ?? null,
    expiryDays: r.expiryDays,
    alias: r.alias ?? null,
    reason: r.reason ?? null,
    status: r.status,
    createdAt: r.createdAt,
    requestExpiresAt: r.requestExpiresAt,
    decidedAt: r.decidedAt ?? null,
    decidedBy: r.decidedBy ? personOf(r.decidedBy, names) : null,
    rejectReason: r.rejectReason ?? null,
    revealExpiresAt: r.revealExpiresAt ?? null,
    tokenId: r.tokenId ?? null,
  }));
}

// Flow 2 / T-L7-8: the stored ceiling (1-365; a stored value outside the range
// fails the read, Rule 60.16), else the default of 90. Read per request.
export async function getKeyRequestMaxExpiryDays(): Promise<number> {
  return (
    (await getOperationToggles())?.keyRequestMaxExpiryDays ??
    KEY_REQUEST_DEFAULT_MAX_EXPIRY_DAYS
  );
}

// Roles x operation, `POST /api/litellm/key-requests`: the auditor stays
// read-only; an internal-admin or internal-org-admin who is also an auditor
// keeps the writer's right. A null actor (no valid identity) never requests.
export function mayRequestKey(actor: WriteActor | null): boolean {
  if (!actor) return false;
  return (
    !actor.roles.includes(INTERNAL_AUDITOR_ROLE) || isMatrixWriter(actor.roles)
  );
}
