import "server-only";

import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  GetCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { auditCategory } from "@llm-usage-lens/shared";
import type {
  AuditAction,
  AuditRecord,
  AuditSnapshot,
} from "@llm-usage-lens/shared";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { appendAuditRecord, auditPutItem } from "./audit";
import { deliverAuditLine } from "./audit-delivery";
import type { TransactItem } from "./audit";
import type { AccessErrorCode, AuditContext } from "./result";

// Source: docs/specs/2026-11-10-access-control.md — "Audit log" semantics and
// "Storage boundary (D26.2)"; contract R2 decisions 2-3. A success commits its
// audit item in the same transaction; a conditional failure maps to the code
// planned for that item and writes no record; any other error writes one
// separate `failed` record and rethrows.

export async function getItem(
  PK: string,
  SK: string,
  options: { consistent?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const res = await getDocumentClient().send(
    new GetCommand({
      TableName: getTableName(),
      Key: { PK, SK },
      ...(options.consistent ? { ConsistentRead: true } : {}),
    }),
  );
  return res.Item ?? null;
}

const BATCH_GET_SIZE = 100;
// A bounded resend loop: DynamoDB returns UnprocessedKeys under throttling, and
// a loop that never ends would hide it (Rule 60.17).
const BATCH_GET_MAX_ATTEMPTS = 8;

// Exponential backoff before a resend (attempt 1 = first retry), capped at 1 s;
// AWS advises it for BatchGetItem UnprocessedKeys. The caller adds full jitter.
export function batchGetBackoffMs(attempt: number): number {
  return Math.min(1000, 50 * 2 ** (attempt - 1));
}

// Items that exist for `keys`: duplicates read once, absent keys omitted, one
// BatchGetItem per 100 keys, unprocessed keys resent (T-PF1-4).
export async function batchGetItems(
  keys: ReadonlyArray<{ PK: string; SK: string }>,
): Promise<Record<string, unknown>[]> {
  const unique = [
    ...new Map(keys.map((k) => [`${k.PK}\u0000${k.SK}`, k])).values(),
  ];
  const found: Record<string, unknown>[] = [];
  const table = getTableName();
  for (let i = 0; i < unique.length; i += BATCH_GET_SIZE) {
    let pending: Array<{ PK: string; SK: string }> | undefined = unique
      .slice(i, i + BATCH_GET_SIZE)
      .map(({ PK, SK }) => ({ PK, SK }));
    let attempts = 0;
    while (pending && pending.length > 0) {
      attempts += 1;
      if (attempts > BATCH_GET_MAX_ATTEMPTS) {
        throw new Error("BatchGetItem left keys unprocessed");
      }
      if (attempts > 1) {
        const delay = Math.random() * batchGetBackoffMs(attempts - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      const res = await getDocumentClient().send(
        new BatchGetCommand({ RequestItems: { [table]: { Keys: pending } } }),
      );
      found.push(...(res.Responses?.[table] ?? []));
      pending = res.UnprocessedKeys?.[table]?.Keys as
        | Array<{ PK: string; SK: string }>
        | undefined;
    }
  }
  return found;
}

export type AuditSpec = {
  action: AuditAction;
  target?: { type: string; id: string };
  teamId?: string;
  before?: AuditSnapshot;
  after?: AuditSnapshot;
};

function buildRecord(
  spec: AuditSpec,
  ctx: AuditContext,
  result: "success" | "failed",
): AuditRecord {
  return {
    actor: ctx.actor,
    action: spec.action,
    category: auditCategory(spec.action, result),
    result,
    timestamp: ctx.now.toISOString(),
    requestId: ctx.requestId,
    ...(spec.target ? { target: spec.target } : {}),
    ...(spec.teamId ? { teamId: spec.teamId } : {}),
    ...(spec.before ? { before: spec.before } : {}),
    ...(spec.after ? { after: spec.after } : {}),
  };
}

// Only a pure collision is resent: at least one TransactionConflict and no
// failed condition (a ConditionalCheckFailed is never retried).
function isPureTransactionConflict(error: unknown): boolean {
  if (!(error instanceof TransactionCanceledException)) return false;
  const reasons = error.CancellationReasons ?? [];
  return (
    reasons.some((r) => r.Code === "TransactionConflict") &&
    reasons.every((r) => r.Code === "TransactionConflict" || r.Code === "None")
  );
}

export type CommitResult = { ok: true } | { ok: false; code: AccessErrorCode };

// `conflictCodes` maps a failed condition at an item index to its error code;
// unlisted indexes default to CONFLICT. `retryOnConflict` (add paths only)
// resends once on a pure TransactionConflict.
export async function commitAudited(args: {
  items: TransactItem[];
  audit: AuditSpec;
  ctx: AuditContext;
  conflictCodes?: Partial<Record<number, AccessErrorCode>>;
  retryOnConflict?: boolean;
}): Promise<CommitResult> {
  const {
    items,
    audit,
    ctx,
    conflictCodes = {},
    retryOnConflict = false,
  } = args;
  try {
    const record = buildRecord(audit, ctx, "success");
    const command = new TransactWriteCommand({
      TransactItems: [...items, auditPutItem(record, ctx.sequence.next)],
    });
    // Access Control spec - "Delete a created team", Behaviours of the guard:
    // every add writes the team item, so two adds can collide. An add path opts
    // in to one retry on a pure TransactionConflict (never on a failed
    // condition); a second answers CONFLICT.
    try {
      await getDocumentClient().send(command);
    } catch (first) {
      if (!retryOnConflict || !isPureTransactionConflict(first)) throw first;
      await getDocumentClient().send(command);
    }
    ctx.sequence.next += 1;
    await deliverAuditLine(record);
    return { ok: true };
  } catch (error) {
    if (error instanceof TransactionCanceledException) {
      const reasons = error.CancellationReasons ?? [];
      const index = reasons.findIndex(
        (r) => r.Code === "ConditionalCheckFailed",
      );
      if (index >= 0 && index < items.length) {
        return { ok: false, code: conflictCodes[index] ?? "CONFLICT" };
      }
      if (reasons.some((r) => r.Code === "TransactionConflict")) {
        return { ok: false, code: "CONFLICT" };
      }
    }
    try {
      const failed = buildRecord(audit, ctx, "failed");
      await appendAuditRecord(failed, ctx.sequence.next);
      ctx.sequence.next += 1;
      await deliverAuditLine(failed);
    } catch (auditError) {
      throw new AggregateError(
        [error, auditError],
        "write failed and its failed audit record could not be stored",
      );
    }
    throw error;
  }
}

// A read that is itself audited (spec - Audit log: audit-log views and
// access-review exports). Written after the read succeeds; a failed write
// throws, so an unaudited view is never served.
export async function recordAuditedRead(
  audit: AuditSpec,
  ctx: AuditContext,
): Promise<void> {
  const record = buildRecord(audit, ctx, "success");
  await appendAuditRecord(record, ctx.sequence.next);
  ctx.sequence.next += 1;
  await deliverAuditLine(record);
}
