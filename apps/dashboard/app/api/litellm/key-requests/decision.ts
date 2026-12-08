import "server-only";

import type { KeyRequest, LiteLLMOperationName } from "@llm-usage-lens/shared";
import { z } from "zod";

import type { MatrixArgs } from "@/lib/api/matrix-route";
import { notFoundResponse } from "@/lib/api/matrix-route";
import {
  jsonError,
  parseInput,
  parseJsonBody,
  recordDeniedWrite,
} from "@/lib/api/respond";
import { findTeamEntry } from "@/lib/api/team-directory";
import { getAffiliation } from "@/lib/data/access/affiliations";
import { getKeyRequest } from "@/lib/data/litellm/key-requests";
import { getTeamLink } from "@/lib/data/litellm/team-links";
import { enabledOperations, requireEnabled } from "@/lib/litellm/read-views";
import {
  liteLLMErrorResponse,
  openModeRefusal,
} from "@/lib/litellm/route-guard";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4 and 8
// (approve and reject: the callers of generateMemberKey on the team, never the
// requester; order: session, permission before parsing, ids and body, toggle,
// then the target; the server reads the request again and re-checks scope,
// membership, link and both toggles); threat LT41. The shared half of approve
// and reject, as M4's decision.ts.

export type Decidable = { request: KeyRequest; teamId: string };

// A body that is absent altogether is the empty object (reject's reason is
// optional); anything present is parsed strictly.
export async function parseOptionalBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  if (request.body === null) return parseInput({}, schema);
  return parseJsonBody(request, schema);
}

export async function loadDecidable(
  { request, params, session, actor, refuse }: MatrixArgs,
  config: {
    toggle: LiteLLMOperationName;
    denied: {
      action: "litellm.keyrequest.approve" | "litellm.keyrequest.reject";
      pattern: string;
    };
    // Parsing that must precede the toggle (the reject body).
    parse?: () => Promise<void>;
  },
): Promise<Decidable | Response> {
  const refused = openModeRefusal();
  if (refused) return refused;

  const id = parseInput(params.id, z.uuid());
  if (config.parse) await config.parse();

  try {
    requireEnabled(await enabledOperations(), [
      config.toggle,
      "generateMemberKey",
    ]);
  } catch (error) {
    const response = liteLLMErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const found = await getKeyRequest(id);
  if (!found) return notFoundResponse();

  const meta = await findTeamEntry(found.teamId);
  const scopeRefusal = await refuse({
    operation: "member",
    team: meta
      ? { teamId: meta.teamId, departmentId: meta.departmentId }
      : null,
  });
  if (scopeRefusal) return scopeRefusal;
  if (!meta) return notFoundResponse();

  if (actor.oid === found.requesterOid) {
    await recordDeniedWrite(request, session.user.oid, config.denied);
    return jsonError(403, "FORBIDDEN", "You cannot decide your own request");
  }
  if (found.status !== "pending") {
    return jsonError(409, "CONFLICT", "The request has already been decided");
  }

  // The world as it is now, not as the request found it (LT40).
  if (!(await getTeamLink(found.teamId))) {
    return jsonError(409, "CONFLICT", "The team is not connected to LiteLLM");
  }
  const affiliation = await getAffiliation(found.requesterOid);
  if (affiliation?.teamId !== found.teamId) {
    return jsonError(409, "CONFLICT", "The requester is no longer in the team");
  }
  return { request: found, teamId: found.teamId };
}
