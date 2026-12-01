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

// Approve without a sign-in (D-AP-4): somebody now matches; the server's sentence is shown.
const APPROVE_AGAIN_CONFLICT =
  "This person now has a record. Open Approve again.";

export function accessErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (
      error.code === "CONFLICT" &&
      (error.message === SETTLE_CONFLICT ||
        error.message === APPROVE_AGAIN_CONFLICT)
    ) {
      return error.message;
    }
    if (SERVER_MESSAGE_CODES.has(error.code)) return error.message;
    return MESSAGES[error.code] ?? error.message;
  }
  return "Request failed — try again";
}
