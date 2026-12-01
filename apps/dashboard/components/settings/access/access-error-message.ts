import { ApiRequestError } from "@/lib/query/fetch-api";

// Source: docs/specs/2026-11-10-access-control.md - "API routes (additions)"
// error-code registry. Code-driven copy: no raw code reaches the sentence.
const MESSAGES: Record<string, string> = {
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "That item no longer exists.",
  CONFLICT:
    "This changed since you loaded it, or it clashes with an existing entry. Reload and try again.",
  MANAGED_BY_SSO: "This is managed in Entra. Change it there.",
  SSO_BOUND:
    "This user signs in with single sign-on (Entra), so password actions don't apply.",
  WEAK_PASSWORD: "That password is too weak. Choose a longer one.",
  PRIVILEGED_TARGET:
    "This person holds an administrator role, so they cannot be added through an invite.",
  REAUTH_REQUIRED: "Confirm it's you with a recent sign-in, then try again.",
};

// The server's own sentence names the person, the team or what is left, so it is shown as is.
const SERVER_MESSAGE_CODES = new Set([
  "ALREADY_AFFILIATED",
  "ALREADY_INVITED",
  "TEAM_NOT_EMPTY",
]);

export function isReauthRequired(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === "REAUTH_REQUIRED";
}

// Delete a created team, settle window: the server's sentence says to try again.
const SETTLE_CONFLICT = "The team changed a moment ago. Try again.";

// Approve a person the app already holds (unit AP2, D-AP2-3): each refusal of
// the approve has its own sentence from the server, shown as sent.
const APPROVE_CONFLICTS = new Set([
  "This invite changed. Close and open Approve again.",
  "This person now has a record. Open Approve again.",
  "This address is reserved as another user's single sign-on name. Ask an administrator.",
  "This address is already linked to another person's usage. Ask an administrator.",
  "This person signs in with single sign-on under another address. Add them with that address.",
  "This person is already a member of this team.",
]);

export function accessErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (
      error.code === "CONFLICT" &&
      (error.message === SETTLE_CONFLICT ||
        APPROVE_CONFLICTS.has(error.message))
    ) {
      return error.message;
    }
    if (SERVER_MESSAGE_CODES.has(error.code)) return error.message;
    return MESSAGES[error.code] ?? error.message;
  }
  return "Request failed — try again";
}
