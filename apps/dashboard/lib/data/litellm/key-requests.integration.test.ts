import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { KeyRequestViewSchema } from "@llm-usage-lens/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CURSOR_SECRET,
  auditRecords,
  collectPages,
  ctxAt,
  NOW,
  OID_A,
  OID_B,
} from "@/test/support/access-test-support";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

import {
  LITELLM_KEYREQ_META_SK,
  keyReqGsi1sk,
  keyReqPk,
  keyReqsGsi1pk,
} from "./keys";
import {
  abortReveal,
  approveKeyRequest,
  beginReveal,
  completeReveal,
  createKeyRequest,
  getKeyRequest,
  getKeyRequestMaxExpiryDays,
  listTeamKeyRequests,
  rejectKeyRequest,
  toKeyRequestViews,
} from "./key-requests";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" (flow 1, 4,
// 5, 6, 7: states, expiry computed on read, the conditional writes, the
// two-step reveal, fail closed on `revealing`, audit), "Data model additions"
// (KeyRequest keys and fields), "L7 parameters" (3 open per person, 7-day
// expiry, reveal window), threats LT39, LT42, LT44; tests T-L7-2, T-L7-3,
// T-L7-4, T-L7-6, T-L7-8; Rules 20.6 (GSI paging), 60.22 (DynamoDB Local).
// Only the stored side lives here; role outcomes, LiteLLM calls and statuses
// are in app/api/litellm/key-requests/** (Rule 60.24a, one layer per
// behaviour).
//
// Contract for lib/data/litellm/key-requests.ts (every write returns
// AccessResult; a lost conditional write is { ok: false, code: "CONFLICT" }):
//   createKeyRequest(input, ctx)            input = CreateKeyRequestInput + requesterOid
//   getKeyRequest(id, now?)                 effective status; null when missing
//   approveKeyRequest(request, deciderOid, ctx)
//   rejectKeyRequest(request, deciderOid, reason | undefined, ctx)
//   beginReveal(request, now)               approved -> revealing
//   abortReveal(request)                    revealing -> approved (LiteLLM failed)
//   completeReveal({ request, tokenId }, ctx)  revealing -> revealed + audit, one transaction
//   listTeamKeyRequests(teamId, { status: "open" | "all", cursorSecret, cursor?, now? })
//   toKeyRequestViews(requests)             KeyRequestView[]
//   getKeyRequestMaxExpiryDays()            1-365, default 90
const DAY_MS = 86_400_000;
const base = {
  requesterOid: OID_A,
  teamId: "team-a",
  models: ["claude-sonnet"],
  rpmLimit: 3,
  expiryDays: 30,
  alias: "ci-key",
  reason: "For the CI runner",
};
const APPROVER = "00000000-0000-4000-8000-0000000000a1";

let seq = 0;
const ctx = (now: Date = NOW) => ctxAt(now, `req-${(seq += 1)}`);

const make = async (over: Partial<typeof base> = {}, now: Date = NOW) => {
  const made = await createKeyRequest({ ...base, ...over }, ctx(now));
  if (!made.ok) throw new Error(made.code);
  return made.value;
};
const approved = async () => {
  const request = await make();
  const next = await approveKeyRequest(request, APPROVER, ctx());
  if (!next.ok) throw new Error(next.code);
  return next.value;
};
const rawItem = async (id: string) =>
  (
    await testDoc().send(
      new GetCommand({
        TableName: TEST_TABLE_NAME,
        Key: { PK: keyReqPk(id), SK: LITELLM_KEYREQ_META_SK },
      }),
    )
  ).Item;

beforeAll(ensureTestTable);
beforeEach(clearTable);

describe("create (flow 1; Data model additions - KeyRequest)", () => {
  it("stores one pending item with the requested settings, the spec's keys, version 1 and a 7-day expiry (L7 parameters)", async () => {
    const request = await make();
    expect(request).toMatchObject({
      ...base,
      status: "pending",
      version: 1,
    });
    expect(
      Date.parse(request.requestExpiresAt) - Date.parse(request.createdAt),
    ).toBe(7 * DAY_MS);
    expect(await rawItem(request.requestId)).toMatchObject({
      PK: `LITELLM#KEYREQ#${request.requestId}`,
      SK: "META",
      gsi1pk: keyReqsGsi1pk("team-a"),
      gsi1sk: keyReqGsi1sk("pending", request.createdAt),
      requesterOid: OID_A,
      status: "pending",
    });
  });

  it("is audited once as litellm.keyrequest.create and never stores a key value (LT39)", async () => {
    const request = await make();
    const records = (await auditRecords()).filter(
      (r) => r.action === "litellm.keyrequest.create",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ result: "success" });
    const item = (await rawItem(request.requestId)) ?? {};
    expect(Object.keys(item).filter((k) => /^(key|secret)/i.test(k))).toEqual(
      [],
    );
    expect(JSON.stringify(item)).not.toMatch(/sk-/);
  });

  it("a missing request is null, not an error", async () => {
    expect(
      await getKeyRequest("00000000-0000-4000-8000-00000000dead"),
    ).toBeNull();
  });

  it("a corrupt stored item fails the read instead of being shown (Rule 60.16)", async () => {
    await putRaw({
      PK: keyReqPk("00000000-0000-4000-8000-0000000000c1"),
      SK: "META",
      requestId: "00000000-0000-4000-8000-0000000000c1",
      status: "bogus",
    });
    await expect(
      getKeyRequest("00000000-0000-4000-8000-0000000000c1", NOW),
    ).rejects.toThrow();
  });
});

describe("at most 3 open requests per person, across teams (LT44; T-L7-3)", () => {
  it("the fourth open request is CONFLICT, whatever the team; another person is unaffected", async () => {
    await make({ teamId: "team-a" });
    await make({ teamId: "team-b" });
    await make({ teamId: "team-a" });
    expect(await createKeyRequest(base, ctx())).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(
      await createKeyRequest({ ...base, teamId: "team-c" }, ctx()),
    ).toEqual({ ok: false, code: "CONFLICT" });
    expect(
      (await createKeyRequest({ ...base, requesterOid: OID_B }, ctx())).ok,
    ).toBe(true);
  });

  it("five simultaneous creates by one person: exactly three win (the limit holds inside the transaction)", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => createKeyRequest(base, ctx())),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok)).toHaveLength(2);
  });

  it("an approved request still counts as open", async () => {
    await approved();
    await make();
    await make();
    expect(await createKeyRequest(base, ctx())).toEqual({
      ok: false,
      code: "CONFLICT",
    });
  });

  it("a rejection frees a slot", async () => {
    const first = await make();
    await make();
    await make();
    const rejected = await rejectKeyRequest(first, APPROVER, undefined, ctx());
    expect(rejected.ok).toBe(true);
    expect((await createKeyRequest(base, ctx())).ok).toBe(true);
  });

  it("a completed reveal frees a slot", async () => {
    const request = await approved();
    await make();
    await make();
    const begun = await beginReveal(request, NOW);
    if (!begun.ok) throw new Error(begun.code);
    await completeReveal({ request: begun.value, tokenId: "tok-1" }, ctx());
    expect((await createKeyRequest(base, ctx())).ok).toBe(true);
  });

  it("requests that expired unread free their slots after 7 days", async () => {
    await make();
    await make();
    await make();
    const later = new Date(NOW.getTime() + 7 * DAY_MS + 1000);
    expect((await createKeyRequest(base, ctx(later))).ok).toBe(true);
  });
});

describe("approve and reject are conditional writes (flow 4; LT41; T-L7-4)", () => {
  it("approve moves pending to approved once, sets decidedBy, decidedAt and revealExpiresAt = approval + 7 days, bumps the version and the GSI sort key", async () => {
    const request = await make();
    const at = new Date(NOW.getTime() + 60_000);
    const result = await approveKeyRequest(request, APPROVER, ctx(at));
    if (!result.ok) throw new Error(result.code);
    expect(result.value).toMatchObject({
      status: "approved",
      decidedBy: APPROVER,
      decidedAt: at.toISOString(),
      version: 2,
    });
    expect(Date.parse(result.value.revealExpiresAt ?? "")).toBe(
      at.getTime() + 7 * DAY_MS,
    );
    expect(await rawItem(request.requestId)).toMatchObject({
      status: "approved",
      gsi1sk: keyReqGsi1sk("approved", request.createdAt),
    });
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "litellm.keyrequest.approve",
      ),
    ).toHaveLength(1);
  });

  it("two approvers: exactly one wins, the other is CONFLICT, one audit record (T-L7-4)", async () => {
    const request = await make();
    const [a, b] = await Promise.all([
      approveKeyRequest(request, APPROVER, ctx()),
      approveKeyRequest(request, OID_B, ctx()),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "litellm.keyrequest.approve",
      ),
    ).toHaveLength(1);
  });

  it("an approve racing a reject: one wins and the item is in exactly that state", async () => {
    const request = await make();
    const [a, r] = await Promise.all([
      approveKeyRequest(request, APPROVER, ctx()),
      rejectKeyRequest(request, OID_B, "no", ctx()),
    ]);
    expect([a.ok, r.ok].sort()).toEqual([false, true]);
    const stored = await getKeyRequest(request.requestId, NOW);
    expect(stored?.status).toBe(a.ok ? "approved" : "rejected");
  });

  it("reject stores the optional reason, is audited and cannot be approved afterwards", async () => {
    const request = await make();
    const rejected = await rejectKeyRequest(
      request,
      APPROVER,
      "Use the shared key",
      ctx(),
    );
    if (!rejected.ok) throw new Error(rejected.code);
    expect(rejected.value).toMatchObject({
      status: "rejected",
      rejectReason: "Use the shared key",
      decidedBy: APPROVER,
    });
    expect(await approveKeyRequest(request, APPROVER, ctx())).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(
      (await auditRecords()).filter(
        (r) => r.action === "litellm.keyrequest.reject",
      ),
    ).toHaveLength(1);
  });

  it("reject without a reason stores none (absent, never null)", async () => {
    const request = await make();
    const rejected = await rejectKeyRequest(
      request,
      APPROVER,
      undefined,
      ctx(),
    );
    if (!rejected.ok) throw new Error(rejected.code);
    expect(await rawItem(request.requestId)).not.toHaveProperty("rejectReason");
  });
});

describe("expiry is computed on read (flow 6; T-L7-3)", () => {
  it("a pending request is pending just before requestExpiresAt and expired at it", async () => {
    const request = await make();
    const due = Date.parse(request.requestExpiresAt);
    expect(
      (await getKeyRequest(request.requestId, new Date(due - 1)))?.status,
    ).toBe("pending");
    expect(
      (await getKeyRequest(request.requestId, new Date(due)))?.status,
    ).toBe("expired");
  });

  it("an expired pending request cannot be approved or rejected, even from a stale pending copy", async () => {
    const request = await make();
    const later = new Date(NOW.getTime() + 7 * DAY_MS + 1000);
    expect(await approveKeyRequest(request, APPROVER, ctx(later))).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(
      await rejectKeyRequest(request, APPROVER, undefined, ctx(later)),
    ).toEqual({ ok: false, code: "CONFLICT" });
  });

  it("an approved request is approved just before revealExpiresAt and expired at it; it cannot begin a reveal then", async () => {
    const request = await approved();
    const due = Date.parse(request.revealExpiresAt ?? "");
    expect(
      (await getKeyRequest(request.requestId, new Date(due - 1)))?.status,
    ).toBe("approved");
    expect(
      (await getKeyRequest(request.requestId, new Date(due)))?.status,
    ).toBe("expired");
    expect(await beginReveal(request, new Date(due))).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect((await beginReveal(request, new Date(due - 1))).ok).toBe(true);
  });
});

describe("the two-step reveal (flow 5; LT42; T-L7-6)", () => {
  it("approved -> revealing is conditional: two writers, one wins", async () => {
    const request = await approved();
    const [a, b] = await Promise.all([
      beginReveal(request, NOW),
      beginReveal(request, NOW),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect((await rawItem(request.requestId))?.status).toBe("revealing");
  });

  it.each([
    ["a pending request", () => make()],
    [
      "a rejected request",
      async () => {
        const r = await make();
        const x = await rejectKeyRequest(r, APPROVER, undefined, ctx());
        if (!x.ok) throw new Error(x.code);
        return x.value;
      },
    ],
  ])("%s cannot begin a reveal", async (_name, build) => {
    const request = await build();
    expect(await beginReveal(request, NOW)).toEqual({
      ok: false,
      code: "CONFLICT",
    });
  });

  it("abortReveal returns revealing to approved and the request can be revealed again", async () => {
    const request = await approved();
    const begun = await beginReveal(request, NOW);
    if (!begun.ok) throw new Error(begun.code);
    await abortReveal(begun.value);
    expect((await getKeyRequest(request.requestId, NOW))?.status).toBe(
      "approved",
    );
    expect((await beginReveal(request, NOW)).ok).toBe(true);
  });

  it("completeReveal moves revealing to revealed with the token id and one litellm.keyrequest.reveal audit record, in one step", async () => {
    const request = await approved();
    const begun = await beginReveal(request, NOW);
    if (!begun.ok) throw new Error(begun.code);
    const done = await completeReveal(
      { request: begun.value, tokenId: "tok-abc" },
      ctx(),
    );
    expect(done).toMatchObject({ status: "revealed", tokenId: "tok-abc" });
    expect(await rawItem(request.requestId)).toMatchObject({
      status: "revealed",
      tokenId: "tok-abc",
      gsi1sk: keyReqGsi1sk("revealed", request.createdAt),
    });
    const records = (await auditRecords()).filter(
      (r) => r.action === "litellm.keyrequest.reveal",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ result: "success" });
    expect(JSON.stringify(records[0])).toContain("tok-abc");
    expect(await beginReveal(request, NOW)).toEqual({
      ok: false,
      code: "CONFLICT",
    });
  });

  it("a request left in revealing fails closed: it reads as revealed with no token id, can never begin a reveal, even 30 days later (flow 5)", async () => {
    const request = await approved();
    const begun = await beginReveal(request, NOW);
    if (!begun.ok) throw new Error(begun.code);
    const later = new Date(NOW.getTime() + 30 * DAY_MS);
    const read = await getKeyRequest(request.requestId, later);
    expect(read?.status).toBe("revealed");
    expect(read?.tokenId).toBeUndefined();
    expect(await beginReveal(begun.value, later)).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    const [view] = await toKeyRequestViews(read ? [read] : []);
    expect(view).toMatchObject({ status: "revealed", tokenId: null });
  });

  it("no item written along the whole lifecycle holds an attribute outside the KeyRequest fields (no key value; LT39)", async () => {
    const request = await approved();
    const begun = await beginReveal(request, NOW);
    if (!begun.ok) throw new Error(begun.code);
    await completeReveal({ request: begun.value, tokenId: "tok-1" }, ctx());
    const allowed = new Set([
      "PK",
      "SK",
      "gsi1pk",
      "gsi1sk",
      "expiresAt",
      "requestId",
      "teamId",
      "requesterOid",
      "models",
      "maxBudget",
      "budgetDuration",
      "rpmLimit",
      "tpmLimit",
      "expiryDays",
      "alias",
      "reason",
      "status",
      "createdAt",
      "requestExpiresAt",
      "decidedBy",
      "decidedAt",
      "rejectReason",
      "revealExpiresAt",
      "tokenId",
      "version",
    ]);
    const item = (await rawItem(request.requestId)) ?? {};
    expect(Object.keys(item).filter((k) => !allowed.has(k))).toEqual([]);
  });
});

describe("the team list reads GSI1 and pages with an opaque cursor (Rule 20.6; flow 8)", () => {
  const seedItem = (n: number, status: string, createdAt: string) => {
    const requestId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    return putRaw({
      PK: keyReqPk(requestId),
      SK: "META",
      gsi1pk: keyReqsGsi1pk("team-a"),
      gsi1sk: keyReqGsi1sk(status, createdAt),
      requestId,
      teamId: "team-a",
      requesterOid: `00000000-0000-4000-8000-${String(n + 5000).padStart(12, "0")}`,
      models: ["claude-sonnet"],
      expiryDays: 30,
      status,
      createdAt,
      requestExpiresAt: new Date(
        Date.parse(createdAt) + 7 * DAY_MS,
      ).toISOString(),
      ...(status === "approved"
        ? {
            decidedBy: APPROVER,
            decidedAt: createdAt,
            revealExpiresAt: new Date(
              Date.parse(createdAt) + 7 * DAY_MS,
            ).toISOString(),
          }
        : {}),
      version: 1,
    });
  };

  it("open lists the pending requests of the team only (not approved, rejected or expired ones), oldest first", async () => {
    await seedItem(1, "pending", "2026-11-14T09:00:00.000Z");
    await seedItem(2, "pending", "2026-11-14T08:00:00.000Z");
    await seedItem(3, "approved", "2026-11-14T07:00:00.000Z");
    await seedItem(4, "rejected", "2026-11-14T06:00:00.000Z");
    await seedItem(5, "pending", "2026-11-01T06:00:00.000Z");
    const page = await listTeamKeyRequests("team-a", {
      status: "open",
      cursorSecret: CURSOR_SECRET,
      now: NOW,
    });
    if (!page.ok) throw new Error(page.code);
    expect(page.value.items.map((r) => r.requestId)).toEqual([
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000001",
    ]);
  });

  it("all lists every state with its effective status", async () => {
    await seedItem(1, "pending", "2026-11-14T09:00:00.000Z");
    await seedItem(2, "approved", "2026-11-14T07:00:00.000Z");
    await seedItem(3, "pending", "2026-11-01T06:00:00.000Z");
    const page = await listTeamKeyRequests("team-a", {
      status: "all",
      cursorSecret: CURSOR_SECRET,
      now: NOW,
    });
    if (!page.ok) throw new Error(page.code);
    expect(page.value.items.map((r) => r.status).sort()).toEqual([
      "approved",
      "expired",
      "pending",
    ]);
  });

  it("follows the cursor to the end with no duplicate and no gap, across 120 requests", async () => {
    for (let n = 1; n <= 120; n += 1) {
      await seedItem(
        n,
        "pending",
        new Date(
          Date.parse("2026-11-14T00:00:00.000Z") + n * 1000,
        ).toISOString(),
      );
    }
    const { items } = await collectPages((cursor) =>
      listTeamKeyRequests("team-a", {
        status: "open",
        cursorSecret: CURSOR_SECRET,
        cursor,
        now: NOW,
      }),
    );
    expect(new Set(items.map((r) => r.requestId)).size).toBe(120);
  });

  it("a tampered cursor is refused, not followed", async () => {
    const page = await listTeamKeyRequests("team-a", {
      status: "open",
      cursorSecret: CURSOR_SECRET,
      cursor: "AAAA.bogus",
      now: NOW,
    });
    expect(page.ok).toBe(false);
  });

  it("the list reads only its own team's partition", async () => {
    await seedItem(1, "pending", "2026-11-14T09:00:00.000Z");
    const other = await listTeamKeyRequests("team-b", {
      status: "all",
      cursorSecret: CURSOR_SECRET,
      now: NOW,
    });
    if (!other.ok) throw new Error(other.code);
    expect(other.value.items).toEqual([]);
    const raw = await testDoc().send(
      new QueryCommand({
        TableName: TEST_TABLE_NAME,
        IndexName: "GSI1",
        KeyConditionExpression: "gsi1pk = :p",
        ExpressionAttributeValues: { ":p": keyReqsGsi1pk("team-a") },
      }),
    );
    expect(raw.Items).toHaveLength(1);
  });
});

describe("views (flow 8; KeyRequestViewSchema)", () => {
  it("a view carries the requester, the team name, the decision and no key; absent fields are null", async () => {
    const request = await make();
    const [view] = await toKeyRequestViews([request]);
    expect(KeyRequestViewSchema.parse(view)).toMatchObject({
      id: request.requestId,
      teamId: "team-a",
      requester: { oid: OID_A },
      models: ["claude-sonnet"],
      rpmLimit: 3,
      maxBudget: null,
      budgetDuration: null,
      tpmLimit: null,
      expiryDays: 30,
      alias: "ci-key",
      status: "pending",
      decidedAt: null,
      decidedBy: null,
      rejectReason: null,
      revealExpiresAt: null,
      tokenId: null,
    });
    expect(Object.keys(view ?? {})).not.toContain("key");
  });
});

describe("the expiry ceiling (flow 2; T-L7-8)", () => {
  it("is 90 when nothing is stored, and when the stored toggles carry no ceiling", async () => {
    expect(await getKeyRequestMaxExpiryDays()).toBe(90);
    await putRaw({
      PK: "LITELLM#CONFIG",
      SK: "TOGGLES",
      version: 1,
      toggles: { requestKey: true },
      updatedAt: NOW.toISOString(),
    });
    expect(await getKeyRequestMaxExpiryDays()).toBe(90);
  });

  it.each([1, 30, 365])("reads the stored ceiling %i", async (days) => {
    await putRaw({
      PK: "LITELLM#CONFIG",
      SK: "TOGGLES",
      version: 1,
      toggles: {},
      keyRequestMaxExpiryDays: days,
      updatedAt: NOW.toISOString(),
    });
    expect(await getKeyRequestMaxExpiryDays()).toBe(days);
  });

  it("a stored ceiling outside 1-365 fails the read (Rule 60.16), never silently becomes the default", async () => {
    await putRaw({
      PK: "LITELLM#CONFIG",
      SK: "TOGGLES",
      version: 1,
      toggles: {},
      keyRequestMaxExpiryDays: 400,
      updatedAt: NOW.toISOString(),
    });
    await expect(getKeyRequestMaxExpiryDays()).rejects.toThrow();
  });
});
