import { TeamCreateTrigger } from "@/components/manage/TeamCreateTrigger";
import { PageHeader } from "@/components/layout/PageHeader";

const DESCRIPTION =
  "The teams you may open, with their members and LiteLLM team.";

// The Team list's description and New team action. The page renders it outside
// the list section, so it stays while the list loads or fails (Design System -
// Section states).
export function TeamListHeader({
  canCreateTeam,
  scopeLine,
}: {
  canCreateTeam: boolean;
  scopeLine?: { label: string; names: readonly string[] };
}) {
  return (
    <PageHeader
      description={DESCRIPTION}
      scopeLine={scopeLine}
      actions={canCreateTeam ? <TeamCreateTrigger /> : undefined}
    />
  );
}
