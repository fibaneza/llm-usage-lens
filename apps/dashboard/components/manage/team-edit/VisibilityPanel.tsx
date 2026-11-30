import { VisibilitySection } from "@/components/settings/access/VisibilitySection";
import type { AccessViewer } from "@/components/settings/access/types";

// Design System - Team page, round 4 (D-R4-4): Visibility on the Edit page.
export function VisibilityPanel({
  viewer,
  teamId,
  departmentId,
}: {
  viewer: AccessViewer;
  teamId: string;
  departmentId: string;
}) {
  return (
    <VisibilitySection
      viewer={viewer}
      teamId={teamId}
      departmentId={departmentId}
    />
  );
}
