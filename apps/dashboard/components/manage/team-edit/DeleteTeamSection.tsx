import { DeleteTeamPanel } from "@/components/manage/team-edit/DeleteTeamPanel";
import type { TeamDirectoryEntry } from "@/lib/api/team-directory";
import { loadTeamSummary } from "@/lib/manage/team-summary";

// Reads the version the delete carries inside the panel's own Suspense +
// boundary (Rule 40.4, 60.12; Access Control - Delete a created team, T-TD4).
// A team from an AWS account has no edit target and renders nothing.
export async function DeleteTeamSection({
  entry,
  global,
}: {
  entry: TeamDirectoryEntry;
  global: boolean;
}) {
  const { editTarget } = await loadTeamSummary(entry, { global });
  if (editTarget === undefined) return null;
  return (
    <DeleteTeamPanel
      team={{
        teamId: editTarget.teamId,
        name: editTarget.name,
        version: editTarget.version,
      }}
    />
  );
}
