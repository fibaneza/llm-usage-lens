import { notFound } from "next/navigation";

import { auth } from "@/auth";
import { Panel } from "@/components/display/Panel";
import { PageHeader } from "@/components/layout/PageHeader";
import { AddMemberPanel } from "@/components/manage/team-edit/AddMemberPanel";
import { DeleteTeamSection } from "@/components/manage/team-edit/DeleteTeamSection";
import { TeamAdminsPanel } from "@/components/manage/team-edit/TeamAdminsPanel";
import { TeamDetailsSection } from "@/components/manage/team-edit/TeamDetailsSection";
import { VisibilityPanel } from "@/components/manage/team-edit/VisibilityPanel";
import { accessCapabilities } from "@/components/settings/access/capabilities";
import { Skeleton } from "@/components/ui/skeleton";
import { globalRolesOf, resolveScope } from "@/lib/auth/policy";
import { INTERNAL_AUDITOR_ROLE } from "@/lib/auth/roles";
import { loadSettingsAccessViewer } from "@/lib/auth/settings-access";
import { isMatrixWriter } from "@/lib/auth/write-policy";
import { authorizationFor } from "@/lib/litellm/route-guard";
import { managementAccessFor } from "@/lib/manage-access";
import { findTeamInScope } from "@/lib/manage/team-scope";
import { pageMetadata } from "@/lib/nav";

const SKELETON = <Skeleton className="h-40 w-full" />;

// Design System - Team page, round 4 (unit TM2, D-R4-4, T-TM5): the Edit page.
// Access is the Team page's: an unknown team and one outside the caller's scope
// are the same not-found page (Access Control - Enforcement item 2). A panel the
// caller may not use is absent; every write is still decided by its route
// (Rule 10.3). The auditor reads Details only (D-TM2c).
export default async function TeamEditPage({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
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

  const viewer = await loadSettingsAccessViewer(session);
  const capabilities = viewer ? accessCapabilities(viewer) : null;
  const created = !entry.hasAwsAccount;
  const writer = isMatrixWriter(roles);
  const auditor = !writer && roles.includes(INTERNAL_AUDITOR_ROLE);
  const panel = (title: string) => ({
    title,
    boundaryTitle: title.toLowerCase(),
    skeleton: SKELETON,
    resetKeys: [teamId],
  });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        breadcrumb={[
          { label: "Team", href: "/dashboard/manage/team" },
          {
            label: entry.teamName,
            href: `/dashboard/manage/team/${encodeURIComponent(teamId)}`,
          },
          { label: "Edit" },
        ]}
      />
      {created && (writer || auditor) ? (
        <Panel {...panel("Details")} refreshOnRetry>
          <TeamDetailsSection
            entry={entry}
            global={access.global}
            readOnly={auditor}
          />
        </Panel>
      ) : null}
      {viewer && capabilities?.members ? (
        <Panel {...panel("Add member")}>
          <AddMemberPanel viewer={viewer} teamId={teamId} />
        </Panel>
      ) : null}
      {viewer && capabilities?.teamAdmins ? (
        <Panel {...panel("Team leads")}>
          <TeamAdminsPanel viewer={viewer} teamId={teamId} />
        </Panel>
      ) : null}
      {viewer && capabilities?.visibility ? (
        <Panel {...panel("Visibility")}>
          <VisibilityPanel
            viewer={viewer}
            teamId={teamId}
            departmentId={entry.departmentId}
          />
        </Panel>
      ) : null}
      {created && writer ? (
        <Panel {...panel("Delete team")} refreshOnRetry>
          <DeleteTeamSection entry={entry} global={access.global} />
        </Panel>
      ) : null}
    </div>
  );
}

export const metadata = pageMetadata("/dashboard/manage/team");
