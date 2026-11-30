import { MembersSection } from "@/components/settings/access/MembersSection";
import type { AccessViewer } from "@/components/settings/access/types";

// Design System - Team page, round 4 (D-R4-4): the add form of the member list,
// on the Edit page. The writes are decided by their routes (Rule 10.3).
export function AddMemberPanel({
  viewer,
  teamId,
}: {
  viewer: AccessViewer;
  teamId: string;
}) {
  return <MembersSection viewer={viewer} teamId={teamId} part="form" />;
}
