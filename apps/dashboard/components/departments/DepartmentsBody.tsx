"use client";

import { Building2 } from "lucide-react";
import { useMemo } from "react";

import { EmptyState } from "@/components/display/EmptyState";
import { UpdatingRegion } from "@/components/display/UpdatingRegion";
import { ExportButton } from "@/components/table/ExportButton";
import { UsageTable } from "@/components/table/UsageTable";
import { Skeleton } from "@/components/ui/skeleton";
import { useDepartments } from "@/hooks/useDepartments";
import { withPriceMissingColumn } from "@/lib/csv";
import { type DateRange, previousRange } from "@/lib/date-range";
import { sectionData } from "@/lib/query/section-data";

import {
  DEPARTMENTS_CSV_COLUMNS,
  departmentsColumns,
  type DepartmentTableRow,
} from "./departments-columns";

type DepartmentsBodyProps = {
  range: DateRange;
  // The URL's own date values, carried into each row link (issue #75).
  urlRange: Record<string, string | null>;
};

function rangeParams(range: DateRange) {
  return { dateFrom: range.dateFrom, dateTo: range.dateTo };
}

// Loads the departments for the range: a skeleton while pending, the section
// boundary's alert if it fails (Rule 40.4, 60.12). The previous period only
// feeds the Change column through a second, non-blocking request -- if it is
// pending or fails the table still renders, without a delta.
export function DepartmentsBody({ range, urlRange }: DepartmentsBodyProps) {
  const departmentsQuery = useDepartments(rangeParams(range));
  const departments = sectionData(departmentsQuery);
  const previous = useDepartments(rangeParams(previousRange(range)));
  // The previous period never feeds Change while its own request is pending.
  const previousData =
    previous.isPlaceholderData || departmentsQuery.isPlaceholderData
      ? undefined
      : previous.data;
  const columns = useMemo(() => departmentsColumns(urlRange), [urlRange]);
  const data = useMemo<DepartmentTableRow[]>(() => {
    const previousCosts = new Map(
      (previousData?.departments ?? []).map((d) => [
        d.departmentId,
        // An incomplete previous period is not comparable (PM-D6).
        (d.priceMissingCount ?? 0) > 0 ? null : d.cost,
      ]),
    );
    return (departments?.departments ?? []).map((department) => ({
      ...department,
      previousCost: previousCosts.get(department.departmentId) ?? null,
    }));
  }, [departments, previousData]);

  if (departments === undefined) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-full max-w-xs" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }

  const updating = departmentsQuery.isPlaceholderData;

  if (departments.departments.length === 0) {
    return (
      <UpdatingRegion updating={updating}>
        {updating ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <EmptyState
            icon={Building2}
            title={`No departments with usage between ${range.dateFrom} and ${range.dateTo}`}
            description="Try a wider date range."
          />
        )}
      </UpdatingRegion>
    );
  }

  return (
    <UpdatingRegion updating={updating}>
      <UsageTable<DepartmentTableRow>
        data={data}
        columns={columns}
        getRowId={(row) => row.departmentId}
        initialSort={{ id: "cost", desc: true }}
        searchKey="departmentName"
        searchPlaceholder="Search by department"
        caption="Departments"
        emptyState={
          <p className="text-muted-foreground py-6 text-center text-sm">
            No departments match your search.
          </p>
        }
        toolbarActions={({ rows, visibleColumnIds }) => (
          <ExportButton
            disabled={updating}
            filename={`departments-${range.dateFrom}-${range.dateTo}.csv`}
            columns={withPriceMissingColumn(
              visibleColumnIds.flatMap(
                (id) => DEPARTMENTS_CSV_COLUMNS[id] ?? [],
              ),
              rows,
              (row) => row.priceMissingCount,
            )}
            rows={rows}
          />
        )}
      />
    </UpdatingRegion>
  );
}
