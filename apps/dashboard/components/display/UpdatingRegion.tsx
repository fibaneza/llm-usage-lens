import type { ReactNode } from "react";

// Design System — Caching Strategy (PERF-2): while a new date range loads, the
// previous range's data stays on screen inside a busy region (the "updating"
// state Ranking shows) instead of a skeleton.
export function UpdatingRegion({
  updating,
  className,
  children,
}: {
  updating: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div aria-busy={updating ? "true" : undefined} className={className}>
      {children}
    </div>
  );
}
