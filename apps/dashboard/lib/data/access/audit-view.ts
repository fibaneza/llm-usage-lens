import "server-only";

import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  AUDIT_VIEW_MAX_DAYS,
  AUDIT_VIEW_PAGE_SIZE,
  AUDIT_VIEW_SCAN_LIMIT,
  AuditViewRecordSchema,
} from "@llm-usage-lens/shared";
import type { AuditViewPage, AuditViewRecord } from "@llm-usage-lens/shared";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { decodeCursor, encodeCursor } from "./cursor";
import { listIdentitiesBounded } from "./identities";
import { auditPk } from "./keys";
import type { AccessResult, AuditContext } from "./result";
import { recordAuditedRead } from "./store";

// Source: docs/specs/2026-11-10-access-control.md - "Audit log" -> "Range,
// pages and search" (T-AD1, T-AD2) and T-R4-4: 50 records a page, at most 31
// day partitions and (with q) 2,000 scanned records per request; the snapshots
// are neither searched nor returned (AuditViewRecordSchema drops them); the
// view is audited once, after a successful read, without the search text.
// Nothing here is cached (Rule 60.10).
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BATCH = 250;
const DAY_MS = 86_400_000;

export type AuditRangeInput = {
  dateFrom: string;
  dateTo: string;
  dir: "asc" | "desc";
  q?: string;
  cursor?: string;
  cursorSecret: string;
};

function daysOf(from: string, to: string, dir: "asc" | "desc"): string[] {
  const days: string[] = [];
  const end = Date.parse(`${to}T00:00:00.000Z`);
  for (let t = Date.parse(`${from}T00:00:00.000Z`); t <= end; t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return dir === "desc" ? days.reverse() : days;
}

type Resume = { index: number; sk?: string };

function resumeFrom(
  input: AuditRangeInput,
  days: string[],
): Resume | "BAD_CURSOR" {
  if (input.cursor === undefined) return { index: 0 };
  // The cursor is not bound to q; the range, direction and limits are
  // re-checked on every request, so it cannot widen access.
  const decoded = decodeCursor(input.cursor, input.cursorSecret);
  if (!decoded.ok) return "BAD_CURSOR";
  const { day, sk, dir } = decoded.value;
  if (dir !== input.dir || day === undefined || !DAY.test(day)) {
    return "BAD_CURSOR";
  }
  const index = days.indexOf(day);
  if (index < 0) return "BAD_CURSOR";
  return sk === undefined ? { index } : { index, sk };
}

async function personIdsMatching(needle: string): Promise<Set<string>> {
  const { items } = await listIdentitiesBounded();
  const oids = new Set<string>();
  for (const person of items) {
    if (
      person.displayName?.toLowerCase().includes(needle) ||
      person.email?.toLowerCase().includes(needle)
    ) {
      oids.add(person.oid);
    }
  }
  return oids;
}

function matcher(needle: string, people: Set<string>) {
  return (r: AuditViewRecord): boolean =>
    [r.action, r.result, r.code, r.target?.type, r.target?.id, r.actor].some(
      (field) => field?.toLowerCase().includes(needle),
    ) ||
    people.has(r.actor) ||
    (r.target?.type === "identity" && people.has(r.target.id));
}

export async function viewAuditRange(
  input: AuditRangeInput,
  ctx: AuditContext,
): Promise<AccessResult<AuditViewPage>> {
  const days = daysOf(input.dateFrom, input.dateTo, input.dir);
  const resume = resumeFrom(input, days);
  if (resume === "BAD_CURSOR") return { ok: false, code: "BAD_CURSOR" };

  const needle = input.q?.toLowerCase();
  const matches =
    needle === undefined
      ? undefined
      : matcher(needle, await personIdsMatching(needle));

  const items: AuditViewRecord[] = [];
  let scanned = 0;
  let reached: string | undefined;
  let next: { day: string; sk?: string } | undefined;
  let index = resume.index;
  let visited = 0;

  // `full` means the page or the scan budget is used up: the next record seen
  // proves there is more and becomes the continuation point.
  const full = () =>
    items.length >= AUDIT_VIEW_PAGE_SIZE ||
    (matches !== undefined && scanned >= AUDIT_VIEW_SCAN_LIMIT);

  walk: while (index < days.length && visited < AUDIT_VIEW_MAX_DAYS) {
    const day = days[index];
    if (day === undefined) break;
    let startKey: Record<string, unknown> | undefined =
      index === resume.index && resume.sk !== undefined
        ? { PK: auditPk(day), SK: resume.sk }
        : undefined;
    visited += 1;
    let lastSk: string | undefined;
    do {
      const limit = full()
        ? 1
        : matches === undefined
          ? AUDIT_VIEW_PAGE_SIZE - items.length + 1
          : Math.min(BATCH, AUDIT_VIEW_SCAN_LIMIT - scanned);
      const res = await getDocumentClient().send(
        new QueryCommand({
          TableName: getTableName(),
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": auditPk(day) },
          Limit: limit,
          ...(input.dir === "desc" ? { ScanIndexForward: false } : {}),
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      for (const raw of res.Items ?? []) {
        if (full()) {
          next = lastSk === undefined ? { day } : { day, sk: lastSk };
          break walk;
        }
        const record = AuditViewRecordSchema.parse(raw);
        scanned += 1;
        reached = day;
        lastSk = String(raw.SK);
        if (matches === undefined || matches(record)) items.push(record);
      }
      startKey = res.LastEvaluatedKey;
    } while (startKey);
    reached = day;
    index += 1;
  }

  if (next === undefined && index < days.length) {
    const day = days[index];
    if (day !== undefined) next = { day };
  }

  await recordAuditedRead(
    {
      action: "audit.view",
      target: {
        type: "audit",
        id:
          input.dateFrom === input.dateTo
            ? input.dateFrom
            : `${input.dateFrom}..${input.dateTo}`,
      },
    },
    ctx,
  );

  const cursor =
    next === undefined
      ? undefined
      : encodeCursor(
          {
            day: next.day,
            ...(next.sk !== undefined ? { sk: next.sk } : {}),
            dir: input.dir,
          },
          input.cursorSecret,
        );
  return {
    ok: true,
    value: {
      items,
      ...(cursor !== undefined ? { cursor } : {}),
      ...(matches !== undefined &&
      cursor !== undefined &&
      items.length < AUDIT_VIEW_PAGE_SIZE &&
      reached !== undefined
        ? { searchedTo: reached }
        : {}),
    },
  };
}
