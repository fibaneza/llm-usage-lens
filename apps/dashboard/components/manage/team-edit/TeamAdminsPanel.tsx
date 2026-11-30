import { TeamAdminsSection } from "@/components/settings/access/TeamAdminsSection";
import type { AccessViewer } from "@/components/settings/access/types";

// Design System - Team page, round 4 (D-R4-4): Team admins on the Edit page.
export function TeamAdminsPanel({
  viewer,
  teamId,
}: {
  viewer: AccessViewer;
  teamId: string;
}) {
  return <TeamAdminsSection viewer={viewer} teamId={teamId} />;
}
