import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { appendAuditRecord, resetDeniedAudit } from "@/lib/data/access/audit";
import {
  auditToday,
  deniedToday,
  expectData,
  expectError,
  invoke,
  signInAs,
} from "@/test/support/governance-route-support";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

import { GET } from "../audit/route";

// Source: docs/specs/2026-11-10-access-control.md - "API routes (additions)"
// (/api/audit GET internal-admin or internal-auditor, audited), "Audit log"
// (audit-log views are themselves audited; never secrets), "Audit log" ->
// "Range, pages and search" (unit AD1, 2026-11-27: `dateFrom`/`dateTo` replace
// `day`, newest first by default, 50 a page, `q` 2-100 characters trimmed,
// one `audit.view` record per request with the range as target and no search
// text, a bad cursor audits nothing; T-AD1, T-AD2) and "Enforcement" items 2
// and 4. The cross-cutting 401, no-store and denied-audit cases are the route
// registry's (Rule 60.23: test/route-registry.ts). The read itself (day walk,
// 31-day and 2,000-record limits, cursor, search fields) is proved once in
// lib/data/access/audit.integration.test.ts. Only `@/auth` is mocked.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const AUDIT = "/api/audit";
const DAY = "2026-10-01";
const RANGE = `dateFrom=${DAY}&dateTo=${DAY}`;
const get = (query = "") =>
  invoke(GET, { method: "GET", path: `${AUDIT}${query}` });

type Item = {
  action: string;
  actor: string;
  requestId: string;
  result: string;
  timestamp: string;
  [key: string]: unknown;
};
type Listed = { items: Item[]; cursor?: string; searchedTo?: string };

async function seed(
  day: string,
  count: number,
  over: { targetId?: (i: number) => string } = {},
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await appendAuditRecord({
      actor: "oid-actor",
      action: "groupmap.create",
      category: "change",
      target: { type: "groupmap", id: over.targetId?.(i) ?? `g-${i}` },
      result: "success",
      timestamp: new Date(
        Date.parse(`${day}T00:00:00.000Z`) + i * 1000,
      ).toISOString(),
      requestId: `req-${day}-${i}`,
    });
  }
}

const ids = (d: Listed) => d.items.map((i) => i.requestId);
const reqs = (day: string, ns: number[]) => ns.map((n) => `req-${day}-${n}`);
const viewsToday = async () =>
  (await auditToday()).filter((r) => r.action === "audit.view");

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  resetDeniedAudit();
  signInAs("admin");
});

describe("GET /api/audit", () => {
  // Role table unchanged (T-AD1): admin and auditor only; the viewer, org admin
  // and no-role session are refused before parsing, with no record at all.
  it.each(["viewer", "orgAdmin", "noRoles"] as const)(
    "403 FORBIDDEN for %s, before parsing; no audit.view and no denied record (T-AD1)",
    async (caller) => {
      await seed(DAY, 1);
      signInAs(caller);
      await expectError(await get(`?${RANGE}`), 403, "FORBIDDEN");
      await expectError(await get("?dateFrom=nope&q=x"), 403, "FORBIDDEN");
      expect(await auditToday()).toEqual([]);
      expect(await deniedToday()).toEqual([]);
    },
  );

  it.each(["admin", "auditor"] as const)(
    "%s reads a range newest first by default, as { items } (T-AD1)",
    async (caller) => {
      await seed("2026-10-01", 2);
      await seed("2026-10-02", 2);
      await seed("2026-10-04", 1);
      signInAs(caller);
      const data = await expectData<Listed>(
        await get("?dateFrom=2026-10-01&dateTo=2026-10-03"),
      );
      expect(ids(data)).toEqual([
        ...reqs("2026-10-02", [1, 0]),
        ...reqs("2026-10-01", [1, 0]),
      ]);
      expect(data.items[0]).toMatchObject({
        actor: "oid-actor",
        action: "groupmap.create",
        category: "change",
        result: "success",
        target: { type: "groupmap", id: "g-1" },
      });
      expect(data.cursor).toBeUndefined();
    },
  );

  it("an empty range is { items: [] } with no cursor", async () => {
    const data = await expectData<Listed>(
      await get("?dateFrom=2026-01-01&dateTo=2026-01-03"),
    );
    expect(data.items).toEqual([]);
    expect(data.cursor).toBeUndefined();
  });

  it("defaults the range to today (UTC) when no dates are given (T-AD1)", async () => {
    await appendAuditRecord({
      actor: "oid-actor",
      action: "groupmap.create",
      category: "change",
      target: { type: "groupmap", id: "g-today" },
      result: "success",
      timestamp: new Date().toISOString(),
      requestId: "req-today",
    });
    const data = await expectData<Listed>(await get());
    expect(ids(data)).toContain("req-today");
    const today = new Date().toISOString().slice(0, 10);
    expect((await viewsToday())[0]?.target).toEqual({
      type: "audit",
      id: today,
    });
  });

  it("exposes only the sanitised audit fields: no storage keys, no stray attributes, never before/after (T-AD2, T-R4-4)", async () => {
    await putRaw({
      PK: `AUDIT#${DAY}`,
      SK: `${DAY}T11:00:00.000Z#req-secret#00`,
      actor: "oid-actor",
      action: "groupmap.create",
      category: "change",
      target: { type: "groupmap", id: "g-1" },
      before: { displayName: "snapshot-before-sentinel" },
      after: { teamId: "snapshot-after-sentinel" },
      result: "success",
      timestamp: `${DAY}T11:00:00.000Z`,
      requestId: "req-secret",
      expiresAt: 1_900_000_000,
      passwordHash: "hunter2-secret",
    });
    const res = await get(`?${RANGE}`);
    const text = await res.clone().text();
    for (const sentinel of [
      "hunter2-secret",
      "snapshot-before-sentinel",
      "snapshot-after-sentinel",
    ]) {
      expect(text).not.toContain(sentinel);
    }
    const data = await expectData<Listed>(res);
    expect(data.items).toHaveLength(1);
    const keys = Object.keys(data.items[0] ?? {});
    for (const forbidden of [
      "PK",
      "SK",
      "expiresAt",
      "passwordHash",
      "gsi1pk",
      "before",
      "after",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });
});

describe("GET /api/audit: the view is audited (T-AD1)", () => {
  it("writes exactly one audit.view record per successful request, for admin and for auditor; the range is the target", async () => {
    await seed(DAY, 1);
    await expectData(await get("?dateFrom=2026-10-01&dateTo=2026-10-03"));
    let views = await viewsToday();
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      action: "audit.view",
      category: "change",
      result: "success",
      actor: "oid-admin",
      target: { type: "audit", id: "2026-10-01..2026-10-03" },
    });
    signInAs("auditor");
    await expectData(await get(`?${RANGE}`));
    views = await viewsToday();
    expect(views.map((v) => v.actor).sort()).toEqual([
      "oid-admin",
      "oid-auditor",
    ]);
    expect(views.find((v) => v.actor === "oid-auditor")?.target).toEqual({
      type: "audit",
      id: DAY,
    });
  });

  it("never stores the search text in the audit record", async () => {
    await seed(DAY, 1);
    await expectData(await get(`?${RANGE}&q=search-text-sentinel`));
    const views = await viewsToday();
    expect(views).toHaveLength(1);
    expect(JSON.stringify(views[0])).not.toContain("search-text-sentinel");
  });
});

describe("GET /api/audit: range and query bounds (T-AD1, T-AD2)", () => {
  it.each([
    ["a range over 90 days", "dateFrom=2026-01-01&dateTo=2026-06-01"],
    ["a range of 91 days", "dateFrom=2026-07-01&dateTo=2026-09-29"],
    ["dateTo before dateFrom", "dateFrom=2026-10-05&dateTo=2026-10-01"],
    ["an impossible date", "dateFrom=2026-02-30&dateTo=2026-03-01"],
    ["a compact date", "dateFrom=20261001&dateTo=2026-10-02"],
    ["a timestamp", "dateFrom=2026-10-01T00:00:00Z&dateTo=2026-10-02"],
    ["an empty value", "dateFrom=&dateTo="],
  ])("400 BAD_REQUEST for %s; nothing audited", async (_n, query) => {
    await expectError(await get(`?${query}`), 400, "BAD_REQUEST");
    expect(await auditToday()).toEqual([]);
  });

  it("accepts a range of exactly 90 days", async () => {
    await expectData(await get("?dateFrom=2026-07-01&dateTo=2026-09-28"));
    expect(await viewsToday()).toHaveLength(1);
  });

  it.each([
    ["one character", "a"],
    ["only spaces", "%20%20%20"],
    ["a trimmed single character", "%20a%20"],
    ["empty", ""],
    ["101 characters", "x".repeat(101)],
  ])("q of %s is 400 BAD_REQUEST; nothing audited (T-AD2)", async (_n, q) => {
    await seed(DAY, 1);
    await expectError(await get(`?${RANGE}&q=${q}`), 400, "BAD_REQUEST");
    expect(await auditToday()).toEqual([]);
  });

  it.each([
    ["2 characters", "g-"],
    ["100 characters", "g".repeat(100)],
  ])("q of %s is accepted (T-AD2)", async (_n, q) => {
    await seed(DAY, 2);
    await expectData(await get(`?${RANGE}&q=${q}`));
    expect(await viewsToday()).toHaveLength(1);
  });

  it.each(["up", "ASC", "newest", "", "asc,desc"])(
    "dir=%s is 400 BAD_REQUEST; nothing audited (SRT1)",
    async (dir) => {
      await seed(DAY, 2);
      await expectError(
        await get(`?${RANGE}&dir=${encodeURIComponent(dir)}`),
        400,
        "BAD_REQUEST",
      );
      expect(await auditToday()).toEqual([]);
    },
  );

  it("dir=asc returns the range oldest first (SRT1; the default is desc from AD1)", async () => {
    await seed(DAY, 3);
    const data = await expectData<Listed>(await get(`?${RANGE}&dir=asc`));
    expect(ids(data)).toEqual(reqs(DAY, [0, 1, 2]));
  });
});

describe("GET /api/audit: search q (T-AD2)", () => {
  it("returns only the matching records, case-insensitively, with the q trimmed", async () => {
    await seed(DAY, 4, {
      targetId: (i) => (i === 2 ? "Needle-Item" : `g-${i}`),
    });
    const data = await expectData<Listed>(
      await get(`?${RANGE}&q=%20needle%20`),
    );
    expect(ids(data)).toEqual(reqs(DAY, [2]));
  });

  it("does not search the before/after snapshots: no match and nothing leaked (T-AD2, T-R4-4)", async () => {
    await appendAuditRecord({
      actor: "oid-actor",
      action: "groupmap.create",
      category: "change",
      target: { type: "groupmap", id: "g-1" },
      before: { displayName: "snapshotneedle" },
      result: "success",
      timestamp: `${DAY}T11:00:00.000Z`,
      requestId: "req-snap",
    });
    const res = await get(`?${RANGE}&q=snapshotneedle`);
    expect(await res.clone().text()).not.toContain("snapshotneedle");
    expect((await expectData<Listed>(res)).items).toEqual([]);
  });
});

describe("GET /api/audit: pages and cursor (T-AD1)", () => {
  it("pages 50 at a time newest first with an opaque cursor: every record once, one audit.view per request", async () => {
    await seed(DAY, 120);
    const sizes: number[] = [];
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const query: string = `?${RANGE}${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
      }`;
      const data = await expectData<Listed>(await get(query));
      sizes.push(data.items.length);
      seen.push(...ids(data));
      cursor = data.cursor;
    } while (cursor && sizes.length < 10);
    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(
      Array.from({ length: 120 }, (_, i) => `req-${DAY}-${119 - i}`),
    );
    expect(await viewsToday()).toHaveLength(3);
  });

  it("400 BAD_REQUEST for a garbled cursor, one from the other direction and one for another range; nothing more audited", async () => {
    await seed(DAY, 60);
    const first = await expectData<Listed>(await get(`?${RANGE}`));
    const cursor = encodeURIComponent(first.cursor ?? "");
    expect(first.cursor).toBeDefined();
    const before = (await viewsToday()).length;
    await expectError(
      await get(`?${RANGE}&cursor=garbage`),
      400,
      "BAD_REQUEST",
    );
    await expectError(
      await get(`?${RANGE}&dir=asc&cursor=${cursor}`),
      400,
      "BAD_REQUEST",
    );
    await expectError(
      await get(`?dateFrom=2026-10-05&dateTo=2026-10-06&cursor=${cursor}`),
      400,
      "BAD_REQUEST",
    );
    expect(await viewsToday()).toHaveLength(before);
  });
});
