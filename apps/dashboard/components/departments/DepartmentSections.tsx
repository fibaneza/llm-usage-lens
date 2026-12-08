"use client";

import type { DepartmentDetailResponse } from "@llm-usage-lens/shared";
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo } from "react";

import { LazyCostTrendChart } from "@/components/charts/LazyCharts";
import { toTeamTrendSeries } from "@/components/charts/chart-data";
import { CostEstimateIndicator } from "@/components/display/CostEstimateIndicator";
import { EmptyState } from "@/components/display/EmptyState";
import { Panel } from "@/components/display/Panel";
import { numericColumn } from "@/components/table/column-helpers";
import { CostFigure, CountFigure, UsdFigure } from "@/components/table/figures";
import { RankCell } from "@/components/table/RankingList";
import { UsageTable } from "@/components/table/UsageTable";
import type { DateRange } from "@/lib/date-range";
import { withDateRange } from "@/lib/date-range-search-params";

type Team = DepartmentDetailResponse["teams"][number];

const teamColumns = (
  urlRange: Record<string, string | null>,
): ColumnDef<Team>[] => [
  {
    accessorKey: "teamName",
    header: "Team",
    enableHiding: false,
    cell: ({ row }) => (
      <Link
        className="text-primary break-words underline-offset-4 hover:underline md:whitespace-nowrap"
        href={withDateRange(
          `/dashboard/teams/${encodeURIComponent(row.original.teamId)}`,
          { get: (key) => urlRange[key] ?? null },
        )}
      >
        {row.original.teamName}
      </Link>
    ),
  },
  numericColumn<Team>({
    accessorKey: "cost",
    header: "Cost",
    cell: ({ row }) => (
      <CostFigure
        value={row.original.cost}
        priceMissingCount={row.original.priceMissingCount}
      />
    ),
  }),
  numericColumn<Team>({
    accessorKey: "inputTokens",
    header: "Input Tokens",
    cell: ({ row }) => <CountFigure value={row.original.inputTokens} />,
  }),
  numericColumn<Team>({
    accessorKey: "outputTokens",
    header: "Output Tokens",
    cell: ({ row }) => <CountFigure value={row.original.outputTokens} />,
  }),
  numericColumn<Team>({
    accessorKey: "invocations",
    header: "Invocations",
    cell: ({ row }) => <CountFigure value={row.original.invocations} />,
  }),
];

type DepartmentSectionsProps = {
  department: DepartmentDetailResponse;
  range: DateRange;
  urlRange: Record<string, string | null>;
};

// The three data sections under the header (implementation-phases Phase 4.4),
// each in its own boundary so one failure never breaks the page (Rule 40.4).
// Per-user cost is an allocation, so every user row carries the estimate
// marker (Rule 20.3).
export function DepartmentSections({
  department,
  range,
  urlRange,
}: DepartmentSectionsProps) {
  const { dateFrom, dateTo } = urlRange;
  const columns = useMemo(
    () => teamColumns({ dateFrom: dateFrom ?? null, dateTo: dateTo ?? null }),
    [dateFrom, dateTo],
  );
  const resetKey = `${range.dateFrom}:${range.dateTo}`;
  const between = `between ${range.dateFrom} and ${range.dateTo}`;
  const teamNames = Object.fromEntries(
    department.teams.map((t) => [t.teamId, t.teamName]),
  );

  return (
    <>
      <Panel
        title="Teams breakdown"
        boundaryTitle="teams breakdown"
        resetKeys={[resetKey]}
      >
        {department.teams.length === 0 ? (
          <EmptyState size="sm" title={`No teams with usage ${between}`} />
        ) : (
          <UsageTable<Team>
            data={department.teams}
            columns={columns}
            getRowId={(row) => row.teamId}
            initialSort={{ id: "cost", desc: true }}
            caption="Teams in this department"
          />
        )}
      </Panel>
      <Panel
        title="Cost by team over time"
        boundaryTitle="cost by team over time"
        resetKeys={[resetKey]}
      >
        {toTeamTrendSeries(department.teamTrend, teamNames).rows.length ===
        0 ? (
          <EmptyState size="sm" title={`No cost by team ${between}`} />
        ) : (
          <LazyCostTrendChart
            groupBy="team"
            data={department.teamTrend}
            teamNames={teamNames}
            incomplete={(department.priceMissingCount ?? 0) > 0}
          />
        )}
      </Panel>
      <Panel title="Top users" boundaryTitle="top users" resetKeys={[resetKey]}>
        {department.topUsers.length === 0 ? (
          <EmptyState size="sm" title={`No users with usage ${between}`} />
        ) : (
          <ol className="divide-border flex flex-col divide-y">
            {department.topUsers.map((user, index) => (
              <li
                key={user.userId}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
              >
                <RankCell rank={index + 1} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {user.userId}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <UsdFigure
                    value={user.cost}
                    className="font-mono tabular-nums"
                  />
                  {user.costEstimated ? <CostEstimateIndicator /> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </>
  );
}
