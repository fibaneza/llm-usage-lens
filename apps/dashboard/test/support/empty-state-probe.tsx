// Test-only stand-in for `components/display/EmptyState`, so a test can ask
// "did this section render the shared EmptyState?" without knowing the exact
// sentence the section chooses (Design System -- Section states, T-P5S3).
// Use: vi.mock("@/components/display/EmptyState", () => import("@/test/support/empty-state-probe"));
import type { ReactNode } from "react";

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div data-testid="empty-state">
      <p>{title}</p>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}
