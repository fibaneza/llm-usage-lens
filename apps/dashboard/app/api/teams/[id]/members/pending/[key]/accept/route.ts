import {
  AcceptInviteBodySchema,
  MemberAffiliationSchema,
} from "@llm-usage-lens/shared";

import { accessErrorResponse, auditContext } from "@/lib/api/access-route";
import { IdParamSchema } from "@/lib/api/id-param";
import { findMemberInvite } from "@/lib/api/invite-accept";
import { appEnv, matrixWrite, notFoundResponse } from "@/lib/api/matrix-route";
import { findTeam } from "@/lib/api/org-lookup";
import {
  jsonData,
  jsonError,
  parseInput,
  parseJsonBody,
  recordDeniedWrite,
} from "@/lib/api/respond";
import { resolveGlobalRoles } from "@/lib/auth/roles";
import { isMatrixWriter } from "@/lib/auth/write-policy";
import { getAffiliation } from "@/lib/data/access/affiliations";
import { loadGrantedRoles } from "@/lib/data/access/authorization";
import {
  acceptPendingInvite,
  findTenantIdentity,
  hasMemberTeam,
  isBindableIdentity,
} from "@/lib/data/access/pending";
import { configuredTenant } from "@/lib/data/access/sso-binding";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Who, Target, Refusals, Write), D-TM2d (bindable equals
// candidates, every role), threats T-INV1 to T-INV6. Refusal order: permission
// 403 before the body is parsed; id, key and body 400; self accept 403; invite
// missing 409 CONFLICT for a replay, else 404; target not bindable 404 with a
// denied record, any role; privileged target 409 PRIVILEGED_TARGET (T-INV3); a
// Lead's affiliated target 404 with a denied record; on write, an affiliated
// admin target 409 ALREADY_AFFILIATED (T-INV6), an SSO-sourced one
// MANAGED_BY_SSO.
type AcceptContext = { params: Promise<{ id: string; key: string }> };

const PRIVILEGED = [
  "internal-admin",
  "internal-org-admin",
  "internal-auditor",
] as const;

const DENIED = {
  action: "affiliation.invite.accept",
  pattern: "/api/teams/[id]/members/pending/[key]/accept",
} as const;

const handler = matrixWrite(
  { operation: "member", ...DENIED },
  async ({ request, params, session, actor, refuse }) => {
    const teamId = parseInput(params.id, IdParamSchema);
    const team = await findTeam(teamId);
    const refusal = await refuse({ operation: "member", team });
    if (refusal) return refusal;
    const key = parseInput(params.key, IdParamSchema).toLowerCase();
    const body = await parseJsonBody(request, AcceptInviteBodySchema);
    if (body.oid === session.user.oid) {
      await recordDeniedWrite(request, session.user.oid, DENIED);
      return jsonError(403, "FORBIDDEN", "You cannot accept your own invite");
    }

    const invite = await findMemberInvite(teamId, key);
    if (!invite) {
      // A replay: the invite is gone and the target already sits in this team.
      const current = await getAffiliation(body.oid);
      return current?.teamId === teamId
        ? accessErrorResponse("CONFLICT")
        : notFoundResponse();
    }

    // Bindable == candidates for every role (D-TM2d, T-TM2, T-R4-1): the
    // shared predicate judges first, so an unknown, foreign-tenant,
    // non-person or non-matching oid is indistinguishable (R2-B1).
    const tenant = configuredTenant();
    const identity = await findTenantIdentity(body.oid);
    if (!tenant || !identity || !isBindableIdentity(identity, key, tenant)) {
      await recordDeniedWrite(request, session.user.oid, DENIED, "NOT_FOUND");
      return notFoundResponse();
    }

    const held = new Set<string>([
      ...(resolveGlobalRoles(identity.lastSeenRoles, appEnv()) ?? []),
      ...(await loadGrantedRoles(body.oid)),
    ]);
    if (PRIVILEGED.some((role) => held.has(role))) {
      await recordDeniedWrite(
        request,
        session.user.oid,
        DENIED,
        "PRIVILEGED_TARGET",
      );
      return jsonError(
        409,
        "PRIVILEGED_TARGET",
        "The target holds a privileged role",
      );
    }

    // A lead's target must be unaffiliated (candidate rule, learns nothing of
    // membership); an administrator's affiliated target answers 409
    // ALREADY_AFFILIATED from the write (T-INV6).
    if (!isMatrixWriter(actor.roles) && (await hasMemberTeam(body.oid))) {
      await recordDeniedWrite(request, session.user.oid, DENIED, "NOT_FOUND");
      return notFoundResponse();
    }

    const result = await acceptPendingInvite(
      {
        emailOrUpn: key,
        teamId,
        version: invite.version,
        oid: body.oid,
        ...(body.reason ? { reason: body.reason } : {}),
      },
      auditContext(session),
    );
    if (!result.ok) return accessErrorResponse(result.code);
    return jsonData(MemberAffiliationSchema.parse(result.value), {
      status: 201,
    });
  },
);

export const POST = (request: Request, ctx: AcceptContext) =>
  handler(request, ctx);
