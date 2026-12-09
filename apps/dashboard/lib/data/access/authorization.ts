import "server-only";

import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  AdminScopeSchema,
  IdentityRecordSchema,
  RoleGrantSchema,
  isAdminScopeSuspended,
} from "@llm-usage-lens/shared";
import type { AdminScope, RoleGrant } from "@llm-usage-lens/shared";
import type { z } from "zod";

import {
  globalRolesOf,
  hasSessionIdentity,
  isGlobalReader,
} from "@/lib/auth/policy";
import type { PolicySession, ResolveScopeInput } from "@/lib/auth/policy";
import { isMatrixWriter } from "@/lib/auth/write-policy";
import type { WriteActor } from "@/lib/auth/write-policy";
import { memo } from "@/lib/api/request-memo";
import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { getAffiliation } from "./affiliations";
import { getIdentityLink } from "./identity-links";
import { META_SK, identPk } from "./keys";
import { getPerUserApproval } from "./per-user-approval";
import { getItem } from "./store";
import { getVisibility } from "./visibility";

// Source: docs/specs/2026-11-10-access-control.md - "Enforcement" item 4
// (authorization data is never cached: every request reads it fresh) and
// "Evaluation order". The only reader of the per-request policy inputs; never
// call it inside unstable_cache.

async function queryByIdent<S extends z.ZodType>(
  oid: string,
  prefix: string,
  schema: S,
): Promise<z.infer<S>[]> {
  const out: z.infer<S>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const res = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues: { ":pk": identPk(oid), ":sk": prefix },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of res.Items ?? []) out.push(schema.parse(item));
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  return out;
}

// The global roles an oid holds through in-app grants (Access Control spec -
// Roles). Read per request; never cached.
export async function loadGrantedRoles(oid: string): Promise<string[]> {
  const grants = await loadRoleGrants(oid);
  return grants.map((grant) => grant.role);
}

// Memoised within one GET request only (Design System - Caching Strategy,
// "Server, one request"); a write or a second request reads again.
function loadRoleGrants(oid: string): Promise<RoleGrant[]> {
  return memo(`rolegrants:${oid}`, () =>
    queryByIdent(oid, "ROLEGRANT#", RoleGrantSchema),
  );
}

export type AuthorizationRequest = {
  appEnv: "dev" | "prod";
  session: PolicySession;
  // The teams and departments whose visibility the request needs.
  teamIds: readonly string[];
  departmentIds: readonly string[];
};

export async function loadAuthorization(
  request: AuthorizationRequest,
): Promise<ResolveScopeInput> {
  const { appEnv, session } = request;
  const empty = { teams: new Map(), departments: new Map() };
  const base: ResolveScopeInput = {
    appEnv,
    session,
    affiliation: null,
    adminScopes: [],
    roleGrants: [],
    identity: null,
    identityLink: null,
    visibility: empty,
    perUserApproved: true,
  };
  if (!hasSessionIdentity(session)) return base;
  const oid = String(session?.user?.oid);

  const approvalRead =
    appEnv === "prod" ? getPerUserApproval() : Promise.resolve(null);
  // Read for every caller, global readers included: it grants no scope, it only
  // feeds own-usage matching (Access Control spec — Canonical usage identity).
  const identityLinkRead = getIdentityLink(oid);
  // Stored grants are unioned with the claim on every request (Access Control
  // spec - Enforcement item 1, "Effective global roles"); never skipped.
  const roleGrants: RoleGrant[] = await loadRoleGrants(oid);
  const roles = globalRolesOf(session, appEnv, roleGrants);
  const approval = await approvalRead;
  const perUserApproved = appEnv !== "prod" || approval !== null;
  if (roles === null || isGlobalReader(roles)) {
    return {
      ...base,
      roleGrants,
      identityLink: await identityLinkRead,
      perUserApproved,
    };
  }

  // The visibility read does not depend on the others (T-PF1-3).
  const [affiliation, adminScopes, identityLink, visibility] =
    await Promise.all([
      getAffiliation(oid),
      queryByIdent(oid, "ADMINSCOPE#", AdminScopeSchema) as Promise<
        AdminScope[]
      >,
      identityLinkRead,
      getVisibility({
        teamIds: request.teamIds,
        departmentIds: request.departmentIds,
      }),
    ]);
  const identityItem = adminScopes.some((s) => s.source === "sso")
    ? await getItem(identPk(oid), META_SK)
    : null;
  const identity = identityItem
    ? IdentityRecordSchema.parse(identityItem)
    : null;
  return {
    ...base,
    roleGrants,
    affiliation,
    adminScopes,
    identity,
    identityLink,
    visibility,
    perUserApproved,
  };
}

// The caller's roles and live admin scopes for the matrix writes (Access
// Control spec - "Permission matrix"; Enforcement item 4: read per request,
// never cached). Roles are the claim plus in-app grants; scopes are read for
// everyone who is not already a global writer, auditors included, because the
// permissions are a union. Null when the session names no valid identity.
export async function loadWriteActor(request: {
  appEnv: "dev" | "prod";
  session: PolicySession;
}): Promise<WriteActor | null> {
  const { appEnv, session } = request;
  if (!hasSessionIdentity(session)) return null;
  const oid = String(session?.user?.oid);
  const none = new Set<string>();

  const claimRoles = globalRolesOf(session, appEnv, []);
  if (claimRoles === null) return null;
  const grants = await loadRoleGrants(oid);
  const roles = globalRolesOf(session, appEnv, grants) ?? claimRoles;
  if (isMatrixWriter(roles)) {
    return { oid, roles, teamScopes: none, departmentScopes: none };
  }

  const scopes = (await queryByIdent(
    oid,
    "ADMINSCOPE#",
    AdminScopeSchema,
  )) as AdminScope[];
  const identityItem = scopes.some((s) => s.source === "sso")
    ? await getItem(identPk(oid), META_SK)
    : null;
  const identity = identityItem ? IdentityRecordSchema.parse(identityItem) : {};
  const live = scopes.filter((s) => !isAdminScopeSuspended(s, identity));
  return {
    oid,
    roles,
    teamScopes: new Set(
      live.filter((s) => s.scopeType === "team").map((s) => s.scopeId),
    ),
    departmentScopes: new Set(
      live.filter((s) => s.scopeType === "department").map((s) => s.scopeId),
    ),
  };
}
