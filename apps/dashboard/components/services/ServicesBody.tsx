"use client";

import { Layers } from "lucide-react";
import { useMemo } from "react";

import { EmptyState } from "@/components/display/EmptyState";
import { UpdatingRegion } from "@/components/display/UpdatingRegion";
import { ModelUsageNote } from "@/components/ranking/ModelUsageNote";
import { ExportButton } from "@/components/table/ExportButton";
import { UsageTable } from "@/components/table/UsageTable";
import { Skeleton } from "@/components/ui/skeleton";
import { useServices } from "@/hooks/useServices";
import type { DateRange } from "@/lib/date-range";
import { sectionData } from "@/lib/query/section-data";
import { UNTAGGED_SERVICE } from "@/lib/service-label";

import { servicesColumns, servicesCsvColumns } from "./services-columns";

type ServicesBodyProps = {
  range: DateRange;
  urlRange: Record<string, string | null>;
};

export function ServicesBody({ range, urlRange }: ServicesBodyProps) {
  const query = useServices({
    dateFrom: range.dateFrom,
    dateTo: range.dateTo,
  });
  const services = sectionData(query);
  const updating = query.isPlaceholderData;
  const rows = services?.services;
  const totalCost = useMemo(
    () => (rows ?? []).reduce((sum, r) => sum + r.cost, 0),
    [rows],
  );
  const columns = useMemo(
    () => servicesColumns(urlRange, totalCost),
    [urlRange, totalCost],
  );
  const csvColumns = useMemo(() => servicesCsvColumns(totalCost), [totalCost]);

  if (rows === undefined) {
    return <Skeleton className="h-96 w-full" />;
  }
  if (rows.length === 0) {
    return (
      <UpdatingRegion updating={updating}>
        {updating ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <EmptyState
            icon={Layers}
            title={`No services with usage between ${range.dateFrom} and ${range.dateTo}`}
            description="Try a wider date range."
          />
        )}
      </UpdatingRegion>
    );
  }

  const allUntagged = rows.every((r) => r.serviceName === UNTAGGED_SERVICE);

  return (
    <UpdatingRegion updating={updating} className="flex flex-col gap-4">
      <ModelUsageNote />
      {allUntagged ? (
        <p role="status" className="text-muted-foreground text-sm">
          No usage carries a service tag in this period.
        </p>
      ) : null}
      <UsageTable
        data={rows}
        columns={columns}
        getRowId={(r) => `${r.teamId}:${r.serviceName}`}
        initialSort={{ id: "cost", desc: true }}
        searchKey="serviceName"
        searchPlaceholder="Search by service"
        caption="Services"
        emptyState={
          <p className="text-muted-foreground py-6 text-center text-sm">
            No services match your search.
          </p>
        }
        toolbarActions={({ rows: visibleRows, visibleColumnIds }) => (
          <ExportButton
            disabled={updating}
            filename={`services-${range.dateFrom}-${range.dateTo}.csv`}
            columns={visibleColumnIds.flatMap((id) => csvColumns[id] ?? [])}
            rows={visibleRows}
          />
        )}
      />
    </UpdatingRegion>
  );
}
