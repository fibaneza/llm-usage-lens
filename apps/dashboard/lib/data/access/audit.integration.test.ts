import { BatchWriteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

vi.mock("@/lib/dynamodb", () =>
  import("@/test/support/access-test-support").then((m) => m.faultyDynamodb()),
);

import {
  ACTOR,
  CURSOR_SECRET,
  DAY,
  NOW,
  ctxAt,
  faults,
  resetFaults,
} from "@/test/support/access-test-support";
import {
  appendAuditRecord,
  appendDeniedAudit,
  getDeniedSuppressedCount,
  listAuditRecords,
  resetDeniedAudit,
} from "./audit";
import { viewAuditRange } from "./audit-view";
import { auditSk } from "./keys";

// Source: docs/specs/2026-11-10-access-control.md — "Audit log" (schema,
// semantics, Denied attempts D17, retention D3 = 400 days), threats T17, T18,
// T22; contract R2 decision 4 (SK `{timestamp}#{requestId}#{nn}`) and addendum
// B.2. Only the AUDIT# items are read raw here (addendum B.6).
// Assumed API: appendAuditRecord(record, index = 0);
// appendDeniedAudit({ actor, action, requestId, target?, teamId?, now? }) →
// { written: true } | { suppressed: true } | { written: false };
// getDeniedSuppressedCount(): number; resetDeniedAudit(): void;
// listAuditRecords(utcDay): Promise<AuditRecord[]> ordered by SK.
const T0 = NOW.toISOString();
const base = {
  actor: ACTOR,
  action: "affiliation.add" as const,
  category: "change" as const,
  target: { type: "team", id: "t1" },
  result: "success" as const,
  timestamp: T0,
  requestId: "req-1",
};

async function rawAudit(day = DAY) {
  const r = await testDoc().send(
    new QueryCommand({
      TableName: TEST_TABLE_NAME,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": `AUDIT#${day}` },
    }),
  );
  return r.Items ?? [];
}

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  resetFaults();
  resetDeniedAudit();
});

describe("appendAuditRecord", () => {
  it("stores under AUDIT#{day} with SK {timestamp}#{requestId}#{nn}", async () => {
    await appendAuditRecord(base);
    await appendAuditRecord({ ...base, requestId: "req-2" }, 3);
    const items = await rawAudit();
    expect(items.map((i) => i.SK)).toEqual([
      `${T0}#req-1#00`,
      `${T0}#req-2#03`,
    ]);
    expect(items[0]).toMatchObject({ PK: `AUDIT#${DAY}`, actor: ACTOR });
  });

  it("sets expiresAt to timestamp + 400 days in epoch seconds", async () => {
    await appendAuditRecord(base);
    const [item] = await rawAudit();
    expect(item?.expiresAt).toBe(
      Math.floor(NOW.getTime() / 1000) + 400 * 86_400,
    );
  });

  it("keeps several records of one request distinct", async () => {
    await appendAuditRecord(base, 0);
    await appendAuditRecord(base, 1);
    expect(await rawAudit()).toHaveLength(2);
  });

  it("sanitises before/after to allowlisted keys (T17)", async () => {
    await appendAuditRecord({
      ...base,
      before: {
        teamId: "t1",
        password: "hunter2",
        totpSecret: "JBSWY3DP",
        passwordHash: "$argon2id$x",
        token: "tok",
        claims: { a: 1 },
        groups: ["g1"],
      },
      after: { teamId: "t2", nested: { deep: true } },
    } as never);
    const [item] = await rawAudit();
    expect(item?.before).toEqual({ teamId: "t1" });
    expect(item?.after).toEqual({ teamId: "t2" });
    expect(JSON.stringify(item)).not.toMatch(/hunter2|JBSWY3DP|argon2id|tok"/);
  });

  it("lists a day's records in SK order and ignores other days", async () => {
    await appendAuditRecord({ ...base, requestId: "req-b" });
    await appendAuditRecord({ ...base, requestId: "req-a" });
    await appendAuditRecord({
      ...base,
      timestamp: "2026-11-15T00:00:01.000Z",
    });
    const records = await listAuditRecords(DAY);
    expect(records.map((r) => r.requestId)).toEqual(["req-a", "req-b"]);
    expect(await listAuditRecords("2026-11-16")).toEqual([]);
  });
});

describe("audit append-only (T18, T19)", () => {
  it("rejects a record whose SK already exists instead of overwriting it", async () => {
    await appendAuditRecord(base);
    await expect(
      appendAuditRecord({ ...base, actor: "someone-else" }),
    ).rejects.toThrow();
    const items = await rawAudit();
    expect(items).toHaveLength(1);
    expect(items[0]?.actor).toBe(ACTOR);
  });
});

describe("appendDeniedAudit (D17, T22)", () => {
  const denied = {
    actor: ACTOR,
    action: "role.grant" as const,
    requestId: "req-d1",
    code: "FORBIDDEN" as const,
    now: NOW,
  };

  it("writes one denied security record and omits an unknown target", async () => {
    expect(await appendDeniedAudit(denied)).toMatchObject({ written: true });
    const items = await rawAudit();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      actor: ACTOR,
      action: "role.grant",
      result: "denied",
      category: "security",
      requestId: "req-d1",
    });
    expect(items[0]).not.toHaveProperty("target");
    expect(items[0]).not.toHaveProperty("teamId");
  });

  it("stores the error code, and the route only when given", async () => {
    await appendDeniedAudit({
      ...denied,
      code: "PRIVILEGED_TARGET",
      route: { method: "PATCH", pattern: "/api/accounts/[id]" },
    });
    await appendDeniedAudit({
      ...denied,
      actor: "other-oid",
      requestId: "req-d9",
      code: "NOT_FOUND",
    });
    const items = await rawAudit();
    expect(items).toHaveLength(2);
    const withRoute = items.find((i) => i.actor === ACTOR);
    const without = items.find((i) => i.actor === "other-oid");
    expect(withRoute).toMatchObject({
      code: "PRIVILEGED_TARGET",
      route: { method: "PATCH", pattern: "/api/accounts/[id]" },
    });
    expect(without).toMatchObject({ code: "NOT_FOUND" });
    expect(without).not.toHaveProperty("route");
    const records = await listAuditRecords(DAY);
    expect(records.map((r) => r.code).sort()).toEqual([
      "NOT_FOUND",
      "PRIVILEGED_TARGET",
    ]);
  });

  it("is a security record even for a change action", async () => {
    await appendDeniedAudit({ ...denied, action: "affiliation.add" });
    const [record] = await listAuditRecords(DAY);
    expect(record).toMatchObject({ result: "denied", category: "security" });
  });

  it("records target and teamId when the caller passes validated ids", async () => {
    await appendDeniedAudit({
      ...denied,
      target: { type: "team", id: "t9" },
      teamId: "t9",
    });
    const [item] = await rawAudit();
    expect(item).toMatchObject({
      target: { type: "team", id: "t9" },
      teamId: "t9",
    });
  });

  it("suppresses a repeat for the same actor+action within 60 s", async () => {
    await appendDeniedAudit(denied);
    const again = await appendDeniedAudit({
      ...denied,
      requestId: "req-d2",
      now: new Date(NOW.getTime() + 59_000),
    });
    expect(again).toMatchObject({ suppressed: true });
    expect(await rawAudit()).toHaveLength(1);
    expect(getDeniedSuppressedCount()).toBe(1);
  });

  it("allows the same actor+action again after 60 s", async () => {
    await appendDeniedAudit(denied);
    const later = await appendDeniedAudit({
      ...denied,
      requestId: "req-d3",
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(later).toMatchObject({ written: true });
    expect(await rawAudit()).toHaveLength(2);
    expect(getDeniedSuppressedCount()).toBe(0);
  });

  it("does not suppress a different action or a different actor", async () => {
    await appendDeniedAudit(denied);
    await appendDeniedAudit({
      ...denied,
      action: "role.revoke",
      requestId: "r2",
    });
    await appendDeniedAudit({ ...denied, actor: "other-oid", requestId: "r3" });
    expect(await rawAudit()).toHaveLength(3);
    expect(getDeniedSuppressedCount()).toBe(0);
  });

  it("returns { written: false } instead of throwing when the write fails", async () => {
    faults.put = true;
    await expect(appendDeniedAudit(denied)).resolves.toMatchObject({
      written: false,
    });
    faults.put = false;
    expect(await rawAudit()).toHaveLength(0);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Audit log" -> "Range, pages
// and search" (unit AD1; T-AD1, T-AD2) and threat item T-R4-4 (disclosure:
// named fields only; 2,000 records and 31 days per request; the view audited).
// Assumed API (lib/data/access/audit-view.ts):
//   viewAuditRange({ dateFrom, dateTo, dir, q?, cursor?, cursorSecret }, ctx)
//     -> AccessResult<{ items: AuditViewRecord[]; cursor?: string;
//                      searchedTo?: string }>
// `items` are AuditRecord without `before`/`after`. One page is 50 records; a
// request walks at most 31 day partitions and, with `q`, scans at most 2,000
// records; `searchedTo` (the UTC day reached) accompanies the cursor when `q`
// is given. A successful request writes one `audit.view` record; a bad cursor
// writes none.
const PAGE = 50;
type Seed = {
  day: string;
  n: number;
  actor?: string;
  action?: string;
  target?: { type: string; id: string };
  result?: "success" | "failed" | "denied";
  code?: string;
  before?: Record<string, string>;
  after?: Record<string, string>;
};
const reqId = (day: string, n: number) => `req-${day}-${n}`;

async function seedAudit(rows: Seed[]): Promise<void> {
  const items = rows.map((r) => {
    const timestamp = new Date(
      Date.parse(`${r.day}T00:00:00.000Z`) + r.n * 1000,
    ).toISOString();
    const requestId = reqId(r.day, r.n);
    const result = r.result ?? "success";
    return {
      PK: `AUDIT#${r.day}`,
      SK: auditSk(timestamp, requestId, 0),
      actor: r.actor ?? "oid-actor-1",
      action: r.action ?? "affiliation.add",
      category: result === "denied" ? "security" : "change",
      ...(result === "denied" && r.target === undefined
        ? {}
        : { target: r.target ?? { type: "team", id: "t1" } }),
      result,
      ...(r.code ? { code: r.code } : {}),
      ...(r.before ? { before: r.before } : {}),
      ...(r.after ? { after: r.after } : {}),
      timestamp,
      requestId,
      expiresAt: 1_900_000_000,
    };
  });
  for (let i = 0; i < items.length; i += 25) {
    await testDoc().send(
      new BatchWriteCommand({
        RequestItems: {
          [TEST_TABLE_NAME]: items
            .slice(i, i + 25)
            .map((Item) => ({ PutRequest: { Item } })),
        },
      }),
    );
  }
}

// Audit records are write-once, so each call needs its own requestId (T22).
let viewSeq = 0;
const view = (
  input: {
    dateFrom: string;
    dateTo: string;
    dir?: "asc" | "desc";
    q?: string;
    cursor?: string;
  },
  requestId = `req-view-${++viewSeq}`,
) =>
  viewAuditRange(
    { dir: "desc", cursorSecret: CURSOR_SECRET, ...input },
    ctxAt(NOW, requestId),
  );
const okPage = async (...args: Parameters<typeof view>) => {
  const r = await view(...args);
  if (!r.ok) throw new Error(`expected ok, got ${r.code}`);
  return r.value;
};
const ids = (page: { items: { requestId: string }[] }) =>
  page.items.map((i) => i.requestId);
const viewRecords = async () =>
  (await listAuditRecords(DAY)).filter((r) => r.action === "audit.view");

describe("viewAuditRange: day walk and pages (T-AD1)", () => {
  it("walks the days of the range in dir order, newest first or oldest first", async () => {
    await seedAudit([
      { day: "2026-10-01", n: 1 },
      { day: "2026-10-01", n: 2 },
      { day: "2026-10-02", n: 1 },
      { day: "2026-10-03", n: 1 },
      { day: "2026-10-03", n: 2 },
    ]);
    const range = { dateFrom: "2026-10-01", dateTo: "2026-10-03" };
    expect(ids(await okPage({ ...range, dir: "desc" }))).toEqual([
      reqId("2026-10-03", 2),
      reqId("2026-10-03", 1),
      reqId("2026-10-02", 1),
      reqId("2026-10-01", 2),
      reqId("2026-10-01", 1),
    ]);
    expect(ids(await okPage({ ...range, dir: "asc" }))).toEqual([
      reqId("2026-10-01", 1),
      reqId("2026-10-01", 2),
      reqId("2026-10-02", 1),
      reqId("2026-10-03", 1),
      reqId("2026-10-03", 2),
    ]);
  });

  it("returns 50 records a page across day boundaries; the cursor carries on from the day and position", async () => {
    await seedAudit([
      ...Array.from({ length: 30 }, (_, n) => ({ day: "2026-10-01", n })),
      ...Array.from({ length: 30 }, (_, n) => ({ day: "2026-10-02", n })),
    ]);
    const range = { dateFrom: "2026-10-01", dateTo: "2026-10-02" };
    const first = await okPage(range);
    expect(first.items).toHaveLength(PAGE);
    expect(first.cursor).toEqual(expect.any(String));
    const second = await okPage({ ...range, cursor: first.cursor });
    expect(second.items).toHaveLength(10);
    expect(second.cursor).toBeUndefined();
    const all = [...ids(first), ...ids(second)];
    expect(new Set(all).size).toBe(60);
    expect(all.slice(0, 30)).toEqual(
      Array.from({ length: 30 }, (_, i) => reqId("2026-10-02", 29 - i)),
    );
    expect(all.slice(30)).toEqual(
      Array.from({ length: 30 }, (_, i) => reqId("2026-10-01", 29 - i)),
    );
  });

  it("pages one busy day in 50s, every record once", async () => {
    await seedAudit(
      Array.from({ length: 120 }, (_, n) => ({ day: "2026-10-01", n })),
    );
    const range = { dateFrom: "2026-10-01", dateTo: "2026-10-01" };
    const sizes: number[] = [];
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await okPage({ ...range, cursor });
      sizes.push(page.items.length);
      seen.push(...ids(page));
      cursor = page.cursor;
    } while (cursor && sizes.length < 10);
    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(120);
  });

  it("reads at most 31 day partitions per request; the cursor continues on day 32 (T-AD1)", async () => {
    // Newest first from 2026-10-10: day 31 is 2026-09-10, day 32 is 2026-09-09.
    await seedAudit([
      { day: "2026-09-10", n: 1 },
      { day: "2026-09-09", n: 1 },
    ]);
    const range = { dateFrom: "2026-09-01", dateTo: "2026-10-10" };
    const first = await okPage(range);
    expect(ids(first)).toEqual([reqId("2026-09-10", 1)]);
    expect(first.cursor).toEqual(expect.any(String));
    const second = await okPage({ ...range, cursor: first.cursor });
    expect(ids(second)).toEqual([reqId("2026-09-09", 1)]);
    expect(second.cursor).toBeUndefined();
  });

  it("an empty newest 31 days with older records: the first request is an empty page with a cursor, the next returns the older records (T-AD4, How AD1 builds it)", async () => {
    // Newest first from 2026-10-10: days 1-31 are 2026-10-10..2026-09-10 (empty);
    // 2026-09-05 is day 36.
    await seedAudit([{ day: "2026-09-05", n: 1 }]);
    const range = { dateFrom: "2026-09-01", dateTo: "2026-10-10" };
    const first = await okPage(range);
    expect(first.items).toEqual([]);
    expect(first.cursor).toEqual(expect.any(String));
    const second = await okPage({ ...range, cursor: first.cursor });
    expect(ids(second)).toEqual([reqId("2026-09-05", 1)]);
    expect(second.cursor).toBeUndefined();
  });

  it("an empty range is an empty page with no cursor", async () => {
    const page = await okPage({ dateFrom: "2026-10-01", dateTo: "2026-10-03" });
    expect(page.items).toEqual([]);
    expect(page.cursor).toBeUndefined();
  });
});

describe("viewAuditRange: the view is audited (T-AD1)", () => {
  it("writes one audit.view record: the range as target, the viewer as actor, no search text", async () => {
    await seedAudit([{ day: "2026-10-02", n: 1, action: "groupmap.create" }]);
    await okPage({
      dateFrom: "2026-10-01",
      dateTo: "2026-10-03",
      q: "needle-search-text",
    });
    const views = await viewRecords();
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      actor: ACTOR,
      category: "change",
      result: "success",
      target: { type: "audit", id: "2026-10-01..2026-10-03" },
    });
    expect(JSON.stringify(views[0])).not.toContain("needle-search-text");
  });

  it("the target is the day when from and to are equal; an empty result is still audited once", async () => {
    await okPage({ dateFrom: "2026-10-02", dateTo: "2026-10-02" });
    const views = await viewRecords();
    expect(views).toHaveLength(1);
    expect(views[0]?.target).toEqual({ type: "audit", id: "2026-10-02" });
  });

  it("a request that continues with a cursor writes its own audit.view record", async () => {
    await seedAudit(
      Array.from({ length: 60 }, (_, n) => ({ day: "2026-10-01", n })),
    );
    const range = { dateFrom: "2026-10-01", dateTo: "2026-10-01" };
    const first = await okPage(range, "req-view-1");
    await okPage({ ...range, cursor: first.cursor }, "req-view-2");
    expect(await viewRecords()).toHaveLength(2);
  });
});

describe("viewAuditRange: the cursor is signed and bound to its request (T-AD1)", () => {
  const range = { dateFrom: "2026-10-01", dateTo: "2026-10-02" };
  async function firstCursor(dir: "asc" | "desc" = "desc") {
    await seedAudit(
      Array.from({ length: 60 }, (_, n) => ({ day: "2026-10-02", n })),
    );
    const first = await okPage({ ...range, dir });
    if (!first.cursor) throw new Error("expected a cursor");
    return first.cursor;
  }

  it.each([
    [
      "a payload altered after signing",
      (c: string) => c.replace(/^./, (ch) => (ch === "a" ? "b" : "a")),
    ],
    [
      "a cursor with the signature cut off",
      (c: string) => c.split(".")[0] ?? c,
    ],
    ["garbage", () => "garbage"],
  ])("%s is BAD_CURSOR and writes no audit.view record", async (_n, tamper) => {
    const cursor = await firstCursor();
    const result = await view({ ...range, cursor: tamper(cursor) });
    expect(result).toEqual({ ok: false, code: "BAD_CURSOR" });
    expect(await viewRecords()).toHaveLength(1); // the first page only
  });

  it("a cursor signed with another secret is BAD_CURSOR, nothing audited", async () => {
    const cursor = await firstCursor();
    const result = await viewAuditRange(
      { ...range, dir: "desc", cursor, cursorSecret: "another-secret" },
      ctxAt(NOW, "req-x"),
    );
    expect(result).toEqual({ ok: false, code: "BAD_CURSOR" });
    expect(await viewRecords()).toHaveLength(1);
  });

  it("a cursor minted for one direction is BAD_CURSOR under the other (SRT1)", async () => {
    const cursor = await firstCursor("desc");
    expect(await view({ ...range, dir: "asc", cursor })).toEqual({
      ok: false,
      code: "BAD_CURSOR",
    });
    expect(await viewRecords()).toHaveLength(1);
  });

  it("a cursor whose day lies outside the requested range is BAD_CURSOR", async () => {
    const cursor = await firstCursor();
    const result = await view({
      dateFrom: "2026-10-03",
      dateTo: "2026-10-05",
      cursor,
    });
    expect(result).toEqual({ ok: false, code: "BAD_CURSOR" });
    expect(await viewRecords()).toHaveLength(1);
  });
});

describe("viewAuditRange: search q (T-AD2)", () => {
  const D = "2026-10-02";
  const QUUX = "00000000-0000-4000-8000-0000000007a1";
  const ZORK = "00000000-0000-4000-8000-0000000007a2";
  const identity = (oid: string, email: string, displayName: string) =>
    putRaw({
      PK: `IDENT#${oid}`,
      SK: "META",
      gsi1pk: "IDENTS",
      gsi1sk: `IDENT#${oid}`,
      oid,
      tid: "00000000-0000-4000-8000-0000000000ff",
      email,
      displayName,
      lastSignInAt: "2026-01-01T00:00:00.000Z",
      lastSeenRoles: ["internal-viewer"],
      authMethod: "entra",
      version: 1,
    });

  beforeEach(async () => {
    await identity(QUUX, "jane.q@company.com", "Jane Quux");
    await identity(ZORK, "zork.ops@company.com", "Plain Name");
    await seedAudit([
      {
        day: D,
        n: 1,
        action: "groupmap.update",
        target: { type: "alphatype", id: "alpha-1" },
      },
      {
        day: D,
        n: 2,
        action: "role.revoke",
        result: "denied",
        code: "PRIVILEGED_TARGET",
      },
      { day: D, n: 3, target: { type: "team", id: "zeta-77" } },
      { day: D, n: 4, actor: "oid-needle-actor" },
      { day: D, n: 5, actor: QUUX },
      { day: D, n: 6, actor: ZORK },
      { day: D, n: 7, target: { type: "identity", id: QUUX } },
    ]);
  });

  it.each([
    ["action, any case", "GROUPMAP.UPD", [1]],
    ["result", "denie", [2]],
    ["code", "privileged", [2]],
    ["target type", "alphatype", [1]],
    ["target id", "zeta-77", [3]],
    ["actor id", "oid-needle", [4]],
    ["a person's name, as actor and as identity target", "quux", [5, 7]],
    ["a person's email, any case", "ZORK", [6]],
    ["nothing", "nomatch-zz", []],
  ] as Array<[string, string, number[]]>)(
    "q matches by %s (T-AD2)",
    async (_n, q, expected) => {
      const page = await okPage({ dateFrom: D, dateTo: D, q });
      expect(ids(page).sort()).toEqual(expected.map((n) => reqId(D, n)).sort());
    },
  );

  it("never searches or returns the before/after snapshots (T-AD2, T-R4-4)", async () => {
    await seedAudit([
      {
        day: D,
        n: 20,
        before: { displayName: "snapshotneedle" },
        after: { teamId: "snapshotneedle" },
      },
    ]);
    const range = { dateFrom: D, dateTo: D };
    expect((await okPage({ ...range, q: "snapshotneedle" })).items).toEqual([]);
    const all = await okPage(range);
    expect(ids(all)).toContain(reqId(D, 20));
    for (const item of all.items) {
      expect(item).not.toHaveProperty("before");
      expect(item).not.toHaveProperty("after");
    }
    expect(JSON.stringify(all)).not.toContain("snapshotneedle");
  });
});

describe("viewAuditRange: the scan limit (T-AD2, T-R4-4)", () => {
  it("scans at most 2,000 records a request: answers searchedTo and a cursor, and the cursor continues the search", async () => {
    // Newest first: 1,000 on 10-03, then 1,000 of the 1,100 on 10-02 make 2,000.
    await seedAudit([
      ...Array.from({ length: 1000 }, (_, n) => ({ day: "2026-10-03", n })),
      ...Array.from({ length: 1100 }, (_, n) => ({
        day: "2026-10-02",
        n,
      })),
      { day: "2026-10-01", n: 1, target: { type: "team", id: "needle-end" } },
    ]);
    const range = {
      dateFrom: "2026-10-01",
      dateTo: "2026-10-03",
      q: "needle-end",
    };
    const first = await okPage(range);
    expect(first.items).toEqual([]);
    expect(first.cursor).toEqual(expect.any(String));
    expect(first.searchedTo).toBe("2026-10-02");
    const second = await okPage({ ...range, cursor: first.cursor });
    expect(ids(second)).toEqual([reqId("2026-10-01", 1)]);
    expect(second.cursor).toBeUndefined();
    expect(await viewRecords()).toHaveLength(2);
  }, 60_000);
});
