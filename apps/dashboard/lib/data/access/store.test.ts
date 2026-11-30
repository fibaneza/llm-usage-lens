// @vitest-environment node
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/dynamodb", () => ({
  getDocumentClient: () => ({ send }),
  getTableName: () => "test-table",
}));
// CloudWatch delivery is best-effort after the commit and out of scope here.
vi.mock("./audit-delivery", () => ({ deliverAuditLine: async () => {} }));

import type { TransactItem } from "./audit";
import type { AuditContext } from "./result";
import { commitAudited } from "./store";

// Source: docs/specs/2026-11-10-access-control.md - "Delete a created team",
// Behaviours of the guard (T-TD3): the add paths opt in to one resend on a
// transaction conflict; the resend happens only when every cancellation
// reason is TransactionConflict or None; a failed condition is never resent
// and answers the code mapped for its item; a second conflict answers CONFLICT
// with no `failed` record. Every other audited write keeps one send.
const NOW = new Date("2026-12-01T00:00:00.000Z");
const ITEM: TransactItem = {
  Put: {
    TableName: "test-table",
    Item: { PK: "IDENT#oid-1", SK: "AFFILIATION" },
    ConditionExpression: "attribute_not_exists(PK)",
  },
};
const ctx = (): AuditContext => ({
  actor: "oid-actor",
  requestId: "req-1",
  now: NOW,
  sequence: { next: 3 },
});
const audit = {
  action: "affiliation.add" as const,
  target: { type: "identity", id: "oid-1" },
};
const cancelled = (...codes: string[]) =>
  new TransactionCanceledException({
    message: "Transaction cancelled",
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });
const commandNames = () =>
  send.mock.calls.map(
    ([command]) =>
      (command as { constructor: { name: string } }).constructor.name,
  );

beforeEach(() => {
  send.mockReset();
});

describe("commitAudited with retryOnConflict (Access Control - Delete a created team, Behaviours of the guard)", () => {
  it("one TransactionConflict: resends once, answers ok and advances the audit sequence by one", async () => {
    send
      .mockRejectedValueOnce(cancelled("None", "TransactionConflict"))
      .mockResolvedValueOnce({});
    const c = ctx();

    const result = await commitAudited({
      items: [ITEM],
      audit,
      ctx: c,
      retryOnConflict: true,
    });

    expect(result).toEqual({ ok: true });
    expect(commandNames()).toEqual([
      "TransactWriteCommand",
      "TransactWriteCommand",
    ]);
    expect(c.sequence.next).toBe(4);
  });

  it("two TransactionConflicts: two sends, CONFLICT, the sequence is unchanged and no failed record is written", async () => {
    send
      .mockRejectedValueOnce(cancelled("TransactionConflict", "None"))
      .mockRejectedValueOnce(cancelled("TransactionConflict", "None"));
    const c = ctx();

    const result = await commitAudited({
      items: [ITEM],
      audit,
      ctx: c,
      retryOnConflict: true,
    });

    expect(result).toEqual({ ok: false, code: "CONFLICT" });
    // Only the two transactions: no PutCommand for a `failed` record.
    expect(commandNames()).toEqual([
      "TransactWriteCommand",
      "TransactWriteCommand",
    ]);
    expect(c.sequence.next).toBe(3);
  });

  it("a ConditionalCheckFailed is never resent and answers the code mapped for that item", async () => {
    send.mockRejectedValueOnce(cancelled("ConditionalCheckFailed", "None"));
    const c = ctx();

    const result = await commitAudited({
      items: [ITEM],
      audit,
      ctx: c,
      conflictCodes: { 0: "ALREADY_AFFILIATED" },
      retryOnConflict: true,
    });

    expect(result).toEqual({ ok: false, code: "ALREADY_AFFILIATED" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(c.sequence.next).toBe(3);
  });

  it("mixed reasons (a failed condition and a conflict): one send, the specific mapped code, not CONFLICT", async () => {
    send.mockRejectedValueOnce(
      cancelled("ConditionalCheckFailed", "TransactionConflict"),
    );
    const c = ctx();

    const result = await commitAudited({
      items: [ITEM],
      audit,
      ctx: c,
      conflictCodes: { 0: "NOT_FOUND" },
      retryOnConflict: true,
    });

    expect(result).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(c.sequence.next).toBe(3);
  });
});

describe("commitAudited without retryOnConflict (Access Control - Delete a created team, Behaviours of the guard: the resend is opt-in)", () => {
  it("a TransactionConflict is not resent: one send, CONFLICT, no failed record", async () => {
    send.mockRejectedValueOnce(cancelled("TransactionConflict", "None"));
    const c = ctx();

    const result = await commitAudited({ items: [ITEM], audit, ctx: c });

    expect(result).toEqual({ ok: false, code: "CONFLICT" });
    expect(commandNames()).toEqual(["TransactWriteCommand"]);
    expect(c.sequence.next).toBe(3);
  });
});
