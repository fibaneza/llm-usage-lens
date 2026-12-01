import { trace } from "@opentelemetry/api";
import {
  AcceptInviteBodySchema,
  MemberAffiliationSchema,
} from "@llm-usage-lens/shared";

import { accessErrorResponse, auditContext } from "@/lib/api/access-route";
import { IdParamSchema } from "@/lib/api/id-param";
import {
  APPROVE_SENTENCES,
  alreadyAffiliatedMessage,
  findMemberInvite,
} from "@/lib/api/invite-accept";
import { appEnv, matrixWrite, notFoundResponse } from "@/lib/api/matrix-route";
import { findTeam } from "@/lib/api/org-lookup";
import {
  isBadRequestError,
  jsonData,
  jsonError,
  parseInput,
  parseJsonBody,
  recordDeniedWrite,
} from "@/lib/api/respond";
import { resolveGlobalRoles } from "@/lib/auth/roles";
import { decideWrite, isMatrixWriter } from "@/lib/auth/write-policy";
import { getAffiliation } from "@/lib/data/access/affiliations";
import { loadGrantedRoles } from "@/lib/data/access/authorization";
import type { ApproveRefusal } from "@/lib/data/access/pending";
import {
  acceptPendingInvite,
  classifyApproveRefusal,
  findHeldPerson,
  findKeyMatches,
  findLocalUserRef,
  findInviteTarget,
  hasMemberTeam,
  isBindableIdentity,
} from "@/lib/data/access/pending";
import { applyPasswordSignInLink } from "@/lib/data/access/sign-in-sync";
import { configuredTenant } from "@/lib/data/access/sso-binding";
import { getIdentityRecord } from "@/lib/data/access/team-member-lookup";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Who, Target, Refusals, Write), D-TM2d (bindable equals
// candidates, every role), threats T-INV1 to T-INV6; "Approve without a
// sign-in" (unit AP1: D-AP-4 the server decides, D-AP-5 the refusal order,
// D-AP-6 one transaction, T-AP-T1 to T-AP-T5). Refusal order: permission 403
// before the body is parsed; id, key and body 400; the caller's own key 403
// (before the invite is read); invite missing 409 CONFLICT for a replay, else
// 404; for `withoutSignIn` the server's decision (a match without a team 409
// CONFLICT, with a team 409 ALREADY_AFFILIATED, nothing written); target not
// bindable 404 with a denied record, any role; privileged target 409
// PRIVILEGED_TARGET (T-INV3); a Lead's affiliated target 404 with a denied
// record; on write, an affiliated admin target 409 ALREADY_AFFILIATED
// (T-INV6), an SSO-sourced one MANAGED_BY_SSO.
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

// D-AP2-3, D-AP2-4: one denied record with the reason, and the sentence of it.
async function refusedApprove(
  request: Request,
  actor: string,
  reason: ApproveRefusal,
): Promise<Response> {
  await recordDeniedWrite(request, actor, DENIED, "CONFLICT", reason);
  return jsonError(409, "CONFLICT", APPROVE_SENTENCES[reason]);
}

// A body that names both kinds (`oid` and `withoutSignIn`) is a crafted
// request, not a form slip: it leaves one denied record (T-AP2; D-AP-4).
async function isMixedBody(copy: Request): Promise<boolean> {
  try {
    const raw: unknown = await copy.json();
    return (
      typeof raw === "object" &&
      raw !== null &&
      "oid" in raw &&
      "withoutSignIn" in raw
    );
  } catch {
    return false;
  }
}

const handler = matrixWrite(
  { operation: "member", ...DENIED },
  async ({ request, params, session, actor, refuse }) => {
    const teamId = parseInput(params.id, IdParamSchema);
    const team = await findTeam(teamId);
    if (decideWrite(actor, { operation: "member", team }) === "missing") {
      // An administrator naming a team that does not exist: the same 404 as a
      // missing key, with the denied record every other refusal leaves.
      await recordDeniedWrite(request, session.user.oid, DENIED, "NOT_FOUND");
      return notFoundResponse();
    }
    const refusal = await refuse({ operation: "member", team });
    if (refusal) return refusal;
    const key = parseInput(params.key, IdParamSchema).toLowerCase();
    const copy = request.clone();
    let body;
    try {
      body = await parseJsonBody(request, AcceptInviteBodySchema);
    } catch (error) {
      if (isBadRequestError(error) && (await isMixedBody(copy))) {
        await recordDeniedWrite(
          request,
          session.user.oid,
          DENIED,
          "BAD_REQUEST",
        );
      }
      throw error;
    }
    const bodyOid = "oid" in body ? body.oid : null;

    // The caller's own key (T-INV2): the sign-in email or the UPN read from
    // the caller's identity record, lower-cased; before any invite is read.
    const own = new Set<string>();
    if (session.user.email) own.add(session.user.email.toLowerCase());
    const caller = await getIdentityRecord(session.user.oid);
    if (caller?.upn) own.add(caller.upn.toLowerCase());
    if (own.has(key) || bodyOid === session.user.oid) {
      await recordDeniedWrite(request, session.user.oid, DENIED);
      return jsonError(403, "FORBIDDEN", "You cannot accept your own invite");
    }

    const invite = await findMemberInvite(teamId, key);
    if (!invite) {
      // A replay: the invite is gone and the target already sits in this team.
      const replayed =
        bodyOid !== null
          ? (await getAffiliation(bodyOid))?.teamId === teamId
          : (await findKeyMatches(key)).some((m) => m.teamId === teamId);
      if (replayed) {
        return refusedApprove(request, session.user.oid, "replay");
      }
      if (bodyOid === null) {
        await recordDeniedWrite(request, session.user.oid, DENIED, "NOT_FOUND");
      }
      return notFoundResponse();
    }

    if ("withoutSignIn" in body) {
      // T-AP-T1: the server reads again and decides; the client never says
      // that nobody matches. The bindable predicate is the one candidates use.
      const matches = await findKeyMatches(key);
      const unaffiliated = matches.find((m) => m.teamId === null);
      const affiliated = matches.find((m) => m.teamId !== null);
      if (unaffiliated) {
        return refusedApprove(request, session.user.oid, "now-matches");
      }
      if (affiliated?.teamId) {
        await recordDeniedWrite(
          request,
          session.user.oid,
          DENIED,
          "ALREADY_AFFILIATED",
        );
        return jsonError(
          409,
          "ALREADY_AFFILIATED",
          await alreadyAffiliatedMessage(actor, affiliated.teamId, teamId),
        );
      }
      const ctx = auditContext(session);
      const created = await acceptPendingInvite(
        {
          emailOrUpn: key,
          teamId,
          version: invite.version,
          withoutSignIn: true,
          ...(body.displayName ? { displayName: body.displayName } : {}),
          ...(body.reason ? { reason: body.reason } : {}),
        },
        ctx,
      );
      if (!created.ok) {
        if (created.code !== "CONFLICT") {
          return accessErrorResponse(created.code);
        }
        return refusedApprove(
          request,
          session.user.oid,
          await classifyApproveRefusal({
            key,
            teamId,
            version: invite.version,
            oid: null,
          }),
        );
      }
      // The link step of "Identity at creation" (T-AP8): from PENDING#{email},
      // no LiteLLM call; a failure never fails the approve.
      try {
        await applyPasswordSignInLink({
          identity: { oid: created.value.oid, email: key },
          requestId: ctx.requestId,
          now: ctx.now,
          sequence: ctx.sequence,
        });
      } catch (error) {
        // The person and the membership are written; the link can be made
        // later. The failure is recorded on the span (Rule 60.17).
        trace
          .getActiveSpan()
          ?.recordException(error instanceof Error ? error : String(error));
      }
      return jsonData(MemberAffiliationSchema.parse(created.value), {
        status: 201,
      });
    }

    // Bindable == candidates for every role (D-TM2d, T-TM2, T-R4-1): the
    // shared predicate judges first, so an unknown, foreign-tenant,
    // non-person or non-matching oid is indistinguishable (R2-B1).
    const tenant = configuredTenant() ?? null;
    const identity = await findInviteTarget(body.oid);
    // Unit AP2 (D-AP2-1, T-APH-T3): with no identity record the oid must be
    // the one of the held person the server finds under the key.
    const named = identity
      ? isBindableIdentity(identity, key, tenant, await findLocalUserRef(key))
      : (await findHeldPerson(key))?.oid === body.oid;
    if (!named) {
      await recordDeniedWrite(request, session.user.oid, DENIED, "NOT_FOUND");
      return notFoundResponse();
    }

    const held = new Set<string>([
      ...(identity
        ? (resolveGlobalRoles(identity.lastSeenRoles, appEnv()) ?? [])
        : []),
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
    if (!result.ok) {
      if (result.code !== "CONFLICT") return accessErrorResponse(result.code);
      return refusedApprove(
        request,
        session.user.oid,
        await classifyApproveRefusal({
          key,
          teamId,
          version: invite.version,
          oid: body.oid,
        }),
      );
    }
    return jsonData(MemberAffiliationSchema.parse(result.value), {
      status: 201,
    });
  },
);

export const POST = (request: Request, ctx: AcceptContext) =>
  handler(request, ctx);
