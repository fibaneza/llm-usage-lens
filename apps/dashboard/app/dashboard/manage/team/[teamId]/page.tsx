import { notFound } from "next/navigation";

import { auth } from "@/auth";
import { SectionBoundary } from "@/components/display/SectionBoundary";
import { AccessSections } from "@/components/settings/access/AccessSections";
import { accessCapabilities } from "@/components/settings/access/capabilities";
import { TeamPageContent } from "@/components/manage/TeamPageContent";
import { TeamSummarySection } from "@/components/manage/TeamSummarySection";
import { globalRolesOf, resolveScope } from "@/lib/auth/policy";
import { resolveUrlRange } from "@/lib/date-range";
import { INTERNAL_ADMIN_ROLE } from "@/lib/auth/roles";
import type { AccessSectionSlug } from "@/lib/settings-tabs";
import { loadSettingsAccessViewer } from "@/lib/auth/settings-access";
import { isMatrixWriter } from "@/lib/auth/write-policy";
import { authorizationFor } from "@/lib/litellm/route-guard";
import { managementAccessFor } from "@/lib/manage-access";
import { findTeamInScope } from "@/lib/manage/team-scope";
import { scopeLabelFor } from "@/lib/scope-labels";
import { pageMetadata } from "@/lib/nav";

import {
  stepUpWithCredentials,
  stepUpWithDevLogin,
  stepUpWithEntra,
} from "../../../settings/step-up-actions";

// The Team page keeps the member list; the other access sections are on the
// Edit page (Design System - Team page, round 4).
const MEMBER_LIST: readonly AccessSectionSlug[] = ["members"];

// Server-side gate (Access Control - Enforcement item 2, TM1 sentence): an
// unknown team and a team outside the caller's scope are the same not-found
// page. Each write route still enforces its own rights.
export default async function TeamDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ teamId: string }>;
  searchParams?: Promise<{ dateFrom?: string; dateTo?: string }>;
}) {
  const { teamId } = await params;
  const { dateFrom, dateTo } = (await searchParams) ?? {};
  const session = await auth();
  const access = await managementAccessFor(session);
  if (!access.team) notFound();

  const input = await authorizationFor(session);
  const roles = globalRolesOf(session, input.appEnv, input.roleGrants) ?? [];
  const scope = resolveScope({
    ...input,
    session,
    adminScopes: input.adminScopes ?? [],
  });

  const entry = await findTeamInScope(teamId, access.global, scope);
  if (!entry) notFound();

  // Design System - Team page, round 4 (T-TM5): the one button; a caller who
  // may write something on the Edit page gets "Edit team", a read-only caller
  // "Team settings". Every write is still decided by its route.
  const viewer = await loadSettingsAccessViewer(session);
  const capabilities = viewer ? accessCapabilities(viewer) : null;
  const mayEdit =
    isMatrixWriter(roles) ||
    (capabilities !== null &&
      (capabilities.members ||
        capabilities.teamAdmins ||
        capabilities.visibility));

  return (
    <TeamPageContent
      teamId={teamId}
      editLabel={mayEdit ? "Edit team" : "Team settings"}
      canRaiseLimits={roles.includes(INTERNAL_ADMIN_ROLE)}
      scopeLabel={access.global ? null : scopeLabelFor(scope)}
      summary={
        <SectionBoundary title="summary" refreshOnRetry>
          <TeamSummarySection
            entry={entry}
            global={access.global}
            range={resolveUrlRange(dateFrom, dateTo)}
          />
        </SectionBoundary>
      }
      access={
        viewer !== undefined ? (
          <AccessSections
            viewer={viewer}
            stepUp={{
              entra: stepUpWithEntra,
              credentials: stepUpWithCredentials,
              devLogin: stepUpWithDevLogin,
            }}
            sections={MEMBER_LIST}
            membersPart="list"
            teamId={teamId}
          />
        ) : undefined
      }
    />
  );
}

export const metadata = pageMetadata("/dashboard/manage/team");
