import { describe, expect, it } from "vitest";

import { ApiRequestError } from "@/lib/query/fetch-api";

import { accessErrorMessage } from "./access-error-message";

// Source: docs/specs/2026-11-10-access-control.md - "API routes (additions)"
// error-code registry; "Identity, SSO mapping and defaults" (MANAGED_BY_SSO:
// change it in Entra); "Membership" (ALREADY_AFFILIATED: use move);
// "Enforcement" item 6 (stale version -> 409: reload); "Password users"
// (SSO_BOUND, WEAK_PASSWORD); "Recent authentication" (REAUTH_REQUIRED).
//
// Module under test: `components/settings/access/access-error-message.ts`
//   accessErrorMessage(error: unknown): string
// Readable, code-driven copy; the server's message text is never required and
// no raw code ("MANAGED_BY_SSO") leaks into the sentence.
const err = (status: number, code: string, message = "server text") =>
  new ApiRequestError(status, code, message);

describe("accessErrorMessage", () => {
  it.each([
    [403, "FORBIDDEN", /permission|not allowed|can't/i],
    [404, "NOT_FOUND", /not found|no longer exists|doesn't exist/i],
    [409, "CONFLICT", /reload/i],
    [409, "MANAGED_BY_SSO", /entra/i],
    [409, "SSO_BOUND", /(single sign-on|sso|entra)/i],
    [400, "WEAK_PASSWORD", /password/i],
    [403, "REAUTH_REQUIRED", /confirm|sign in again|re-?authenticat/i],
    // INV1, T-INV3: a target holding a global role cannot be bound to an invite.
    [
      409,
      "PRIVILEGED_TARGET",
      /administrator|global role|privileged|cannot be/i,
    ],
  ])("maps %s %s to a readable sentence", (status, code, pattern) => {
    const message = accessErrorMessage(err(status, code));
    expect(message).toMatch(pattern);
    expect(message).not.toContain(code);
  });

  it("tells the user to reload on a stale version (CONFLICT)", () => {
    expect(accessErrorMessage(err(409, "CONFLICT"))).toMatch(/reload/i);
  });

  it("gives every mapped code a distinct message", () => {
    const codes = [
      "FORBIDDEN",
      "NOT_FOUND",
      "CONFLICT",
      "MANAGED_BY_SSO",
      "SSO_BOUND",
      "WEAK_PASSWORD",
      "REAUTH_REQUIRED",
      "PRIVILEGED_TARGET",
    ];
    const messages = codes.map((c) => accessErrorMessage(err(409, c)));
    expect(new Set(messages).size).toBe(codes.length);
  });

  // Access Control - API routes (additions), error registry (D-R4-3, T-TM4;
  // unit TD1 TEAM_NOT_EMPTY): these codes carry the server's message, which
  // names the team or the counts the caller may see, so fixed copy would lose it.
  it.each([
    ["ALREADY_INVITED", "bob@company.com already has an invite to Payments"],
    ["ALREADY_AFFILIATED", "bob@company.com is already a member of Payments"],
    ["TEAM_NOT_EMPTY", "2 members, 1 pending invite"],
  ])("%s returns the server's message, not fixed text", (code, message) => {
    expect(accessErrorMessage(err(409, code, message))).toBe(message);
  });

  // Access Control - Delete a created team, Behaviours of the guard (B4): the
  // settle-window 409 CONFLICT carries its own sentence and shows it; any other
  // CONFLICT keeps the fixed reload text (rule: the server message is shown for
  // CONFLICT only when it equals the settle-window sentence).
  it("CONFLICT with the settle-window sentence shows the server's sentence", () => {
    const sentence = "The team changed a moment ago. Try again.";
    expect(accessErrorMessage(err(409, "CONFLICT", sentence))).toBe(sentence);
  });

  it("CONFLICT with any other server text keeps the fixed reload copy", () => {
    expect(
      accessErrorMessage(err(409, "CONFLICT", "version mismatch")),
    ).toMatch(/reload/i);
  });

  // Access Control - Approve without a sign-in (D-AP-4, unit AP1, T-AP3): the
  // accept route's 409 CONFLICT for "somebody now matches" carries its own
  // sentence, which is shown as is; any other CONFLICT keeps the reload copy.
  it("CONFLICT with the approve-again sentence shows the server's sentence (D-AP-4)", () => {
    const sentence = "This person now has a record. Open Approve again.";
    expect(accessErrorMessage(err(409, "CONFLICT", sentence))).toBe(sentence);
  });

  // Access Control - Approve a person the app already holds (unit AP2),
  // D-AP2-3 refusal table, T-APH-7: each CONFLICT sentence of the approve is
  // shown as the server sent it, never the catch-all reload copy.
  it.each([
    "This invite changed. Close and open Approve again.",
    "This person now has a record. Open Approve again.",
    "This address is reserved as another user's single sign-on name. Ask an administrator.",
    "This address is already linked to another person's usage. Ask an administrator.",
    "This person signs in with single sign-on under another address. Add them with that address.",
    "This person is already a member of this team.",
  ])(
    "CONFLICT with the approve sentence %j shows it as sent (D-AP2-3)",
    (sentence) => {
      expect(accessErrorMessage(err(409, "CONFLICT", sentence))).toBe(sentence);
    },
  );

  it("falls back to the server message for an unmapped code", () => {
    expect(accessErrorMessage(err(400, "BAD_REQUEST", "Invalid email"))).toBe(
      "Invalid email",
    );
  });

  it("uses a generic retry message for a network or unknown error", () => {
    expect(accessErrorMessage(new TypeError("fetch failed"))).toMatch(
      /try again/i,
    );
    expect(accessErrorMessage("boom")).toMatch(/try again/i);
    expect(accessErrorMessage(null)).toMatch(/try again/i);
  });
});
