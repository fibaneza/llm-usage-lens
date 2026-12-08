import {
  CreateKeyRequestResponseSchema,
  CreateKeyRequestInputSchema,
  KeyRequestListQuerySchema,
  KeyRequestListResponseSchema,
} from "@llm-usage-lens/shared";

import {
  accessErrorResponse,
  auditContext,
  cursorSecret,
} from "@/lib/api/access-route";
import { loadManager } from "@/lib/api/matrix-route";
import {
  NOT_FOUND_MESSAGE,
  jsonData,
  jsonError,
  parseJsonBody,
  parseSearchParams,
  recordDeniedWrite,
  withRoute,
} from "@/lib/api/respond";
import { findTeamEntry } from "@/lib/api/team-directory";
import { decideWrite } from "@/lib/auth/write-policy";
import { getAffiliation } from "@/lib/data/access/affiliations";
import { getIdentityLink } from "@/lib/data/access/identity-links";
import { resolveResetRecipients } from "@/lib/data/budget-reset-requests-recipients";
import {
  createKeyRequest,
  getKeyRequestMaxExpiryDays,
  listOwnKeyRequests,
  listTeamKeyRequests,
  mayRequestKey,
  toKeyRequestViews,
} from "@/lib/data/litellm/key-requests";
import { getTeamLink } from "@/lib/data/litellm/team-links";
import { createNotifications } from "@/lib/data/notifications";
import { badRequest, emailsOf } from "@/lib/litellm/member-write";
import { getTeam } from "@/lib/litellm/operations";
import {
  enabledOperations,
  reduceMembers,
  requireEnabled,
} from "@/lib/litellm/read-views";
import {
  liteLLMErrorResponse,
  openModeRefusal,
} from "@/lib/litellm/route-guard";
import { checkKeySettings } from "@/lib/litellm/team-write";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flows 1-3 and
// 8, "API routes", "L7 parameters"; Access Control - "Permission matrix"
// (key-requests rows); threats LT40, LT44. A request changes nothing in
// LiteLLM; the team and the member are read again from LiteLLM at the request
// (LT40) and again at the reveal.

export const dynamic = "force-dynamic";

const notFound = () => jsonError(404, "NOT_FOUND", NOT_FOUND_MESSAGE);
const DENIED = {
  action: "litellm.keyrequest.create",
  pattern: "/api/litellm/key-requests",
} as const;

// The caller's member team, read once in `permit` and reused by the handler;
// keyed by the Request object, so permit and handler must see the same one.
const memberTeams = new WeakMap<Request, string>();

export const POST = withRoute(
  async (request, _ctx, session) => {
    const refused = openModeRefusal();
    if (refused) return refused;
    const body = await parseJsonBody(request, CreateKeyRequestInputSchema);
    const memberTeam = memberTeams.get(request);
    if (!memberTeam) throw new Error("request reached without a member team");

    try {
      requireEnabled(await enabledOperations(), [
        "requestKey",
        "generateMemberKey",
      ]);
    } catch (error) {
      const response = liteLLMErrorResponse(error);
      if (response) return response;
      throw error;
    }

    // Only a member of the team may ask for a key in it (LT40).
    if (body.teamId !== memberTeam) {
      await recordDeniedWrite(request, session.user.oid, DENIED);
      return jsonError(403, "FORBIDDEN", "Insufficient permission");
    }
    const meta = await findTeamEntry(body.teamId);
    if (!meta) return notFound();
    const link = await getTeamLink(body.teamId);
    if (!link) {
      return jsonError(409, "CONFLICT", "The team is not connected to LiteLLM");
    }
    const litellmUserId = (await getIdentityLink(session.user.oid))
      ?.litellmUserId;
    if (!litellmUserId) {
      return jsonError(
        409,
        "CONFLICT",
        "You have no LiteLLM user link in this team",
      );
    }

    try {
      const info = await getTeam({ litellmTeamId: link.litellmTeamId });
      const member = reduceMembers(info.team_memberships, emailsOf(info)).find(
        (m) => m.userId === litellmUserId,
      );
      if (!member) {
        return jsonError(
          409,
          "CONFLICT",
          "You are not a member of the team in LiteLLM",
        );
      }
      if (body.expiryDays > (await getKeyRequestMaxExpiryDays())) {
        throw badRequest("The key expiry is above the allowed maximum");
      }
      await checkKeySettings(
        {
          models: body.models,
          maxBudget: body.maxBudget,
          rpmLimit: body.rpmLimit,
          tpmLimit: body.tpmLimit,
        },
        info,
        litellmUserId,
      );
    } catch (error) {
      const response = liteLLMErrorResponse(error);
      if (response) return response;
      throw error;
    }

    const ctx = auditContext(session);
    const created = await createKeyRequest(
      { ...body, requesterOid: session.user.oid },
      ctx,
    );
    if (!created.ok) return accessErrorResponse(created.code);

    const recipients = await resolveResetRecipients({
      teamId: body.teamId,
      departmentId: meta.departmentId,
      requesterOid: session.user.oid,
      cursorSecret: cursorSecret(),
    });
    await createNotifications(
      recipients.map((recipientOid) => ({
        recipientOid,
        kind: "key-request.requested" as const,
        requestId: created.value.requestId,
        teamId: body.teamId,
      })),
      ctx.now,
    );

    const [view] = await toKeyRequestViews([created.value]);
    return jsonData(CreateKeyRequestResponseSchema.parse({ request: view }), {
      status: 201,
    });
  },
  {
    // The requester is the caller's own member affiliation, never a body
    // field; a caller with none, or an auditor, is refused before parsing.
    permit: async (request, session) => {
      const [affiliation, actor] = await Promise.all([
        getAffiliation(session.user.oid),
        loadManager(session),
      ]);
      if (!affiliation || !mayRequestKey(actor)) return false;
      memberTeams.set(request, affiliation.teamId);
      return true;
    },
    denied: DENIED,
  },
);

export const GET = withRoute(async (request, _ctx, session) => {
  const query = parseSearchParams(request, KeyRequestListQuerySchema);
  const actor = await loadManager(session);

  if (query.teamId === undefined) {
    const affiliation = await getAffiliation(session.user.oid);
    if (!affiliation || !mayRequestKey(actor)) {
      return jsonError(403, "FORBIDDEN", "Insufficient permission");
    }
    const own = await listOwnKeyRequests(session.user.oid, affiliation.teamId);
    return jsonData(
      KeyRequestListResponseSchema.parse({
        items: await toKeyRequestViews(own),
      }),
    );
  }

  // The open requests of a team go to the callers of generateMemberKey on it
  // (a lead in scope, internal-org-admin, internal-admin); a team outside the
  // caller's scope answers the missing-team 404.
  const meta = await findTeamEntry(query.teamId);
  const verdict = actor
    ? decideWrite(actor, {
        operation: "member",
        team: meta
          ? { teamId: meta.teamId, departmentId: meta.departmentId }
          : null,
      })
    : "forbidden";
  if (verdict === "forbidden") {
    return jsonError(403, "FORBIDDEN", "Insufficient permission");
  }
  if (verdict !== "allow" || !meta) return notFound();

  const page = await listTeamKeyRequests(query.teamId, {
    status: "open",
    cursorSecret: cursorSecret(),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  });
  if (!page.ok) return accessErrorResponse(page.code);
  return jsonData(
    KeyRequestListResponseSchema.parse({
      items: await toKeyRequestViews(page.value.items),
      ...(page.value.cursor !== undefined ? { cursor: page.value.cursor } : {}),
    }),
  );
});
