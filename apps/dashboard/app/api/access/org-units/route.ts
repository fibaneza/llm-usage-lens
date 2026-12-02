import { OrgUnitsResponseSchema } from "@llm-usage-lens/shared";
import type { OrgUnitsResponse } from "@llm-usage-lens/shared";

import { loadManager } from "@/lib/api/matrix-route";
import { jsonData, jsonError, withRoute } from "@/lib/api/respond";
import { getAllAccountsCached } from "@/lib/api/cached-reads";
import { getAppTeamsCached } from "@/lib/api/team-directory";
import { isMatrixWriter } from "@/lib/auth/write-policy";
import { INTERNAL_AUDITOR_ROLE } from "@/lib/auth/roles";

// Source: docs/specs/2026-11-10-access-control.md (D37)
// - "Permission matrix" (a team-scope admin manages its team, a
// department-scope admin its department and that department's teams;
// internal-admin, internal-org-admin and, read-only, internal-auditor see the
// whole organisation). The lists come from the AccountMeta registry, so a team
// with no recent usage is included. The registry is organisation data and may
// be cached, and so may the created app teams (Created app teams); the caller's scopes are read per request (Rule 60.10).
const byName = (
  a: { name: string; id: string },
  b: { name: string; id: string },
) =>
  a.name < b.name
    ? -1
    : a.name > b.name
      ? 1
      : a.id < b.id
        ? -1
        : +(a.id > b.id);

export const GET = withRoute(async (_request, _ctx, session) => {
  const actor = await loadManager(session);
  const global =
    actor !== null &&
    (isMatrixWriter(actor.roles) ||
      actor.roles.includes(INTERNAL_AUDITOR_ROLE));
  if (
    actor === null ||
    (!global &&
      actor.teamScopes.size === 0 &&
      actor.departmentScopes.size === 0)
  ) {
    return jsonError(403, "FORBIDDEN", "Insufficient permission");
  }

  const teams = new Map<string, OrgUnitsResponse["teams"][number]>();
  const departments = new Map<
    string,
    OrgUnitsResponse["departments"][number]
  >();
  for (const account of await getAllAccountsCached()) {
    const teamVisible =
      global ||
      actor.teamScopes.has(account.teamId) ||
      actor.departmentScopes.has(account.departmentId);
    if (teamVisible && !teams.has(account.teamId)) {
      teams.set(account.teamId, {
        id: account.teamId,
        name: account.teamName,
        departmentId: account.departmentId,
        hasAwsAccount: true,
      });
    }
    if (
      (global || actor.departmentScopes.has(account.departmentId)) &&
      !departments.has(account.departmentId)
    ) {
      departments.set(account.departmentId, {
        id: account.departmentId,
        name: account.departmentName,
      });
    }
  }
  for (const team of await getAppTeamsCached()) {
    // DP-D1: a created team's department is listed under the same scope rule
    // as a registry department.
    if (
      (global || actor.departmentScopes.has(team.departmentId)) &&
      !departments.has(team.departmentId)
    ) {
      departments.set(team.departmentId, {
        id: team.departmentId,
        name: team.departmentName,
      });
    }
    const visible =
      global ||
      actor.teamScopes.has(team.teamId) ||
      actor.departmentScopes.has(team.departmentId);
    if (visible && !teams.has(team.teamId)) {
      teams.set(team.teamId, {
        id: team.teamId,
        name: team.name,
        departmentId: team.departmentId,
        hasAwsAccount: false,
      });
    }
  }
  return jsonData(
    OrgUnitsResponseSchema.parse({
      teams: [...teams.values()].sort(byName),
      departments: [...departments.values()].sort(byName),
    }),
  );
});
