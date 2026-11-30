import { InviteCandidateSchema } from "@llm-usage-lens/shared";
import { z } from "zod";

import { IdParamSchema } from "@/lib/api/id-param";
import { findMemberInvite } from "@/lib/api/invite-accept";
import { annotateKeyCandidates } from "@/lib/api/invite-candidate-signal";
import { loadManager, notFoundResponse } from "@/lib/api/matrix-route";
import { findTeam } from "@/lib/api/org-lookup";
import { jsonData, jsonError, parseInput, withRoute } from "@/lib/api/respond";
import { decideWrite, mayAttempt } from "@/lib/auth/write-policy";
import { listInviteCandidates } from "@/lib/data/access/pending";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Target, Details), "API routes" (GET .../candidates: no `q`, the
// server-computed candidates for every role, T-TM2; at most 10 rows). A read:
// no audit record. The same gate as the accept write.
type CandidatesContext = { params: Promise<{ id: string; key: string }> };

const handler = withRoute(async (_request, ctx, session) => {
  const params = await ctx.params;
  const actor = await loadManager(session);
  if (!actor || !mayAttempt(actor, "member")) {
    return jsonError(403, "FORBIDDEN", "Insufficient permission");
  }
  const teamId = parseInput(params.id, IdParamSchema);
  const key = parseInput(params.key, IdParamSchema).toLowerCase();
  const team = await findTeam(teamId);
  if (decideWrite(actor, { operation: "member", team }) !== "allow") {
    return notFoundResponse();
  }
  if (!(await findMemberInvite(teamId, key))) return notFoundResponse();
  const rows = await annotateKeyCandidates(
    await listInviteCandidates(key),
    key,
  );
  return jsonData({ items: z.array(InviteCandidateSchema).parse(rows) });
});

export const GET = (request: Request, ctx: CandidatesContext) =>
  handler(request, ctx);
