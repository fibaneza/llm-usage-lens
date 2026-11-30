import { TeamDetailsPanel } from "@/components/manage/team-edit/TeamDetailsPanel";
import type { TeamDirectoryEntry } from "@/lib/api/team-directory";
import { loadTeamSummary } from "@/lib/manage/team-summary";

// Reads the edit target inside the Details panel's own Suspense + boundary so a
// slow or failing read never blocks the page (Rule 40.4, 60.12; Design System -
// Team page, round 4, Details). A team from an AWS account has no edit target.
export async function TeamDetailsSection({
  entry,
  global,
  readOnly,
}: {
  entry: TeamDirectoryEntry;
  global: boolean;
  readOnly?: boolean;
}) {
  const { editTarget } = await loadTeamSummary(entry, { global });
  if (editTarget === undefined) return null;
  return <TeamDetailsPanel team={editTarget} readOnly={readOnly} />;
}
