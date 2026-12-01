"use client";

import { trace } from "@opentelemetry/api";
import { useEffect } from "react";

import { SectionBoundary } from "@/components/display/SectionBoundary";
import { NO_AWS_ACCOUNT } from "@/components/litellm/combined/source-labels";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { sectionData } from "@/lib/query/section-data";

import { useCreatedTeams } from "./useCreatedTeams";

const CAPTION = "Teams without an AWS account";

// M5-D3: created teams have no rollup, so their Bedrock cell is never $0 and
// they stay out of the Bedrock table, its sort, share and CSV. A titled table
// with its own read is its own section (Design System -- Section states;
// T-P5S1): it fails and loads without touching the Bedrock teams table. With
// no team lacking an account it renders nothing, as an empty sentence here
// would be noise (T-P5S5).
export function NoAwsAccountTeams({
  department,
}: {
  department: string | null;
}) {
  return (
    <SectionBoundary
      title="teams without an AWS account"
      resetKeys={[department]}
      fallback={<NoAwsAccountSkeleton />}
    >
      <NoAwsAccountTable department={department} />
    </SectionBoundary>
  );
}

function NoAwsAccountSkeleton() {
  return <Skeleton className="mt-4 h-24 w-full" />;
}

function NoAwsAccountTable({ department }: { department: string | null }) {
  const isMobile = useIsMobile();
  const created = useCreatedTeams();
  const loadError = created.error;

  useEffect(() => {
    if (loadError) trace.getActiveSpan()?.recordException(loadError);
  }, [loadError]);

  const createdData = sectionData(created);
  if (createdData === undefined) return <NoAwsAccountSkeleton />;
  const teams = createdData.teams.filter(
    (team) => !department || team.departmentId === department,
  );
  if (teams.length === 0) return null;

  if (isMobile) {
    return (
      <ul role="list" aria-label={CAPTION} className="mt-4 space-y-3">
        {teams.map((team) => (
          <li
            key={team.teamId}
            className="bg-card rounded-card space-y-1 border p-4"
          >
            <div className="font-medium">{team.teamName}</div>
            <div className="text-muted-foreground text-xs">
              {team.departmentName ?? "—"}
            </div>
            <div className="text-muted-foreground text-sm">
              {NO_AWS_ACCOUNT}
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="mt-4">
      <Table>
        <TableCaption className="mt-0 mb-2 text-left">{CAPTION}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Team</TableHead>
            <TableHead>Department</TableHead>
            <TableHead className="text-right">Bedrock</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {teams.map((team) => (
            <TableRow key={team.teamId}>
              <TableCell className="font-medium">{team.teamName}</TableCell>
              <TableCell>{team.departmentName ?? "—"}</TableCell>
              <TableCell className="text-muted-foreground text-right">
                {NO_AWS_ACCOUNT}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
