import { trace } from "@opentelemetry/api";
import { KeyRevealResponseSchema } from "@llm-usage-lens/shared";
import type { KeyRequest } from "@llm-usage-lens/shared";
import { z } from "zod";

import { auditContext } from "@/lib/api/access-route";
import {
  NOT_FOUND_MESSAGE,
  jsonData,
  jsonError,
  parseInput,
  withRoute,
} from "@/lib/api/respond";
import { getAffiliation } from "@/lib/data/access/affiliations";
import { getIdentityLink } from "@/lib/data/access/identity-links";
import {
  abortReveal,
  beginReveal,
  completeReveal,
  getKeyRequest,
  recordRevealFailed,
} from "@/lib/data/litellm/key-requests";
import { getTeamLink } from "@/lib/data/litellm/team-links";
import type { LiteLLMErrorDetail } from "@/lib/litellm/client";
import { LiteLLMError } from "@/lib/litellm/client";
import { LiteLLMNotSent, LiteLLMOperationRefused } from "@/lib/litellm/gateway";
import {
  PrivilegedTargetError,
  audit,
  emailsOf,
  refusePrivileged,
  snapshot,
} from "@/lib/litellm/member-write";
import { getTeam, revealKeyRequest } from "@/lib/litellm/operations";
import {
  enabledOperations,
  reduceMembers,
  requireEnabled,
} from "@/lib/litellm/read-views";
import {
  liteLLMErrorResponse,
  openModeRefusal,
} from "@/lib/litellm/route-guard";
import {
  assertNotPrivileged,
  checkKeySettings,
} from "@/lib/litellm/team-write";
import { BadRequestError } from "@/lib/api/respond";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 5
// ("Create and reveal once") and 8; threats LT9, LT18, LT39, LT40, LT42, LT43.
// The requester only, on their own approved request until revealExpiresAt. The
// server reads the world again (membership, links, both toggles, the
// privileged-target rule, the requested models and limits against the team as
// it is now), moves approved -> revealing (conditional: two reveals create one
// key), creates the key, and completes in one transaction. The key value is in
// this one response and nowhere else: no item, audit record, log line or span
// attribute holds it. Anyone but the requester gets the missing-request 404.

export const dynamic = "force-dynamic";

const PATTERN = "/api/litellm/key-requests/[id]/reveal";
const ACTION = "litellm.keyrequest.reveal";

const notFound = () => jsonError(404, "NOT_FOUND", NOT_FOUND_MESSAGE);
const conflict = (message: string) => jsonError(409, "CONFLICT", message);

// A LiteLLM answer that proves no key was created: a local refusal, a
// configuration refusal, or an HTTP refusal below 500. A 5xx, a timeout, a
// network failure or an unreadable answer may follow a created key, so those
// leave the request in `revealing` (fail closed: a second key is never created)
// and emit a stray-key record for the operator (LT42).
const NOT_CREATED: readonly LiteLLMErrorDetail[] = [
  "not_configured",
  "invalid_base_url",
  "unauthorised",
  "routes_out_of_date",
];

const keyNotCreated = (error: unknown): boolean =>
  error instanceof LiteLLMOperationRefused ||
  error instanceof LiteLLMNotSent ||
  (error instanceof LiteLLMError &&
    (NOT_CREATED.includes(error.detail) ||
      (error.detail === "upstream_error" &&
        error.status !== undefined &&
        error.status < 500)));

// Id-only operator record (never the key value, LT39): a key may exist that no
// request points at.
function recordStrayKey(
  requestId: string,
  reason: "ambiguous" | "complete-failed",
  tokenId?: string,
): void {
  const name = "key-request.reveal.stray-key";
  const attributes = {
    requestId,
    reason,
    ...(tokenId ? { tokenId } : {}),
  };
  const active = trace.getActiveSpan();
  if (active) {
    active.addEvent(name, attributes);
    return;
  }
  const span = trace.getTracer("llm-usage-lens-key-requests").startSpan(name);
  span.addEvent(name, attributes);
  span.end();
}

export const POST = withRoute(async (request, ctx, session) => {
  const refused = openModeRefusal();
  if (refused) return refused;
  const id = parseInput((await ctx.params).id, z.uuid());

  try {
    requireEnabled(await enabledOperations(), [
      "revealKeyRequest",
      "generateMemberKey",
    ]);
  } catch (error) {
    const response = liteLLMErrorResponse(error);
    if (response) return response;
    throw error;
  }

  // Anyone but the requester: the same 404 as a missing request (LT39).
  const found = await getKeyRequest(id);
  if (!found || found.requesterOid !== session.user.oid) return notFound();
  if (found.status !== "approved") {
    return conflict("The request cannot be revealed");
  }

  const [link, affiliation, identity] = await Promise.all([
    getTeamLink(found.teamId),
    getAffiliation(session.user.oid),
    getIdentityLink(session.user.oid),
  ]);
  if (!link) return conflict("The team is not connected to LiteLLM");
  if (affiliation?.teamId !== found.teamId) {
    return conflict("You are no longer in the team");
  }
  const litellmUserId = identity?.litellmUserId;
  if (!litellmUserId) return conflict("You have no LiteLLM user link");

  try {
    const info = await getTeam({ litellmTeamId: link.litellmTeamId });
    const member = reduceMembers(info.team_memberships, emailsOf(info)).find(
      (m) => m.userId === litellmUserId,
    );
    if (!member) return conflict("You are no longer a member of the team");
    await assertNotPrivileged(litellmUserId);
    try {
      await checkKeySettings(
        {
          models: found.models,
          maxBudget: found.maxBudget,
          rpmLimit: found.rpmLimit,
          tpmLimit: found.tpmLimit,
        },
        info,
        litellmUserId,
      );
    } catch (error) {
      if (error instanceof BadRequestError) {
        return conflict("The request no longer fits the team");
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof PrivilegedTargetError) {
      return refusePrivileged(
        request,
        session,
        { action: ACTION, pattern: PATTERN },
        found.teamId,
        error,
      );
    }
    const response = liteLLMErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const auditCtx = auditContext(session);
  const begun = await beginReveal(found, auditCtx.now);
  if (!begun.ok) return conflict("The request cannot be revealed");

  let issued: Awaited<ReturnType<typeof revealKeyRequest>>;
  try {
    issued = await revealKeyRequest(
      {
        litellmTeamId: link.litellmTeamId,
        litellmUserId,
        dashboardTeamId: found.teamId,
        models: found.models,
        ...optionalSettings(found),
        duration: `${found.expiryDays}d`,
      },
      { actor: { oid: session.user.oid, email: session.user.email ?? null } },
    );
  } catch (error) {
    if (keyNotCreated(error)) await abortReveal(begun.value);
    else recordStrayKey(id, "ambiguous");
    if (!(error instanceof LiteLLMOperationRefused)) {
      await recordRevealFailed(found, auditCtx);
    }
    const cause = error instanceof LiteLLMNotSent ? error.cause : error;
    const response = liteLLMErrorResponse(cause);
    if (response) return response;
    throw cause;
  }

  try {
    await audit(
      session,
      { action: "litellm.key.generate" },
      {
        result: "success",
        teamId: found.teamId,
        target: { type: "litellm-key", id: issued.tokenId },
        after: snapshot({
          litellmUserId,
          models: found.models,
          maxBudget: found.maxBudget,
          budgetDuration: found.budgetDuration,
          rpmLimit: found.rpmLimit,
          tpmLimit: found.tpmLimit,
          keyAlias: found.alias,
        }),
      },
    );
    await completeReveal(
      { request: begun.value, tokenId: issued.tokenId },
      auditCtx,
    );
  } catch (error) {
    recordStrayKey(id, "complete-failed", issued.tokenId);
    throw error;
  }

  return jsonData(
    KeyRevealResponseSchema.parse({ key: issued.key, tokenId: issued.tokenId }),
  );
});

// Only the settings the request holds: absent means omitted, never 0 or null
// (LT10).
function optionalSettings(r: KeyRequest) {
  return {
    ...(r.maxBudget !== undefined ? { maxBudget: r.maxBudget } : {}),
    ...(r.budgetDuration !== undefined
      ? { budgetDuration: r.budgetDuration }
      : {}),
    ...(r.rpmLimit !== undefined ? { rpmLimit: r.rpmLimit } : {}),
    ...(r.tpmLimit !== undefined ? { tpmLimit: r.tpmLimit } : {}),
    ...(r.alias !== undefined ? { keyAlias: r.alias } : {}),
  };
}
