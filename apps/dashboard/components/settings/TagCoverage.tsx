"use client";

import { useMemo } from "react";

import { SectionBoundary } from "@/components/display/SectionBoundary";
import { TagCoverageBar } from "@/components/settings/TagCoverageBar";
import { Skeleton } from "@/components/ui/skeleton";
import { useHydrated } from "@/hooks/useHydrated";
import { useTeams } from "@/hooks/useTeams";
import { resolvePreset } from "@/lib/date-range";
import { sectionData } from "@/lib/query/section-data";

function CoverageSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
    </div>
  );
}

function TagCoverageBody() {
  const hydrated = useHydrated();
  const range = useMemo(() => resolvePreset("30d"), []);
  const query = useTeams({ dateFrom: range.dateFrom, dateTo: range.dateTo });
  const data = hydrated ? sectionData(query) : undefined;

  if (data === undefined) return <CoverageSkeleton />;

  const teams = [...data.teams].sort(
    (a, b) =>
      b.totalTokens - a.totalTokens || a.teamName.localeCompare(b.teamName),
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm">Last 30 days (UTC)</p>
      {teams.length === 0 ? (
        <p className="text-muted-foreground text-sm">No teams to show.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {teams.map((t) => (
            <li key={t.teamId}>
              <TagCoverageBar
                teamName={t.teamName}
                taggedTokens={t.taggedTokens}
                totalTokens={t.totalTokens}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Phase 4.9b, TG-D1/TG-D2: tag coverage per team over the 30d preset, from
// GET /api/teams (already scope-filtered).
export function TagCoverage() {
  return (
    <SectionBoundary title="tag coverage" fallback={<CoverageSkeleton />}>
      <TagCoverageBody />
    </SectionBoundary>
  );
}
