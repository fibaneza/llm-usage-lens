"use client";

import { AuditViewPageSchema } from "@llm-usage-lens/shared";
import type { AuditRecord } from "@llm-usage-lens/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";
import { useState } from "react";

import { EmptyState } from "@/components/display/EmptyState";
import {
  directoryOf,
  personName,
  useIdentityDirectory,
} from "@/components/settings/access/access-queries";
import { useUrlRange } from "@/components/litellm/use-litellm-query";
import { CursorPager } from "@/components/manage/audit/CursorPager";
import {
  SORT_PARAMS,
  SortableHeader,
  readSort,
} from "@/components/tables/SortableHeader";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchApi } from "@/lib/query/fetch-api";
import { sectionData } from "@/lib/query/section-data";
import { formatSydneyTimeSeconds } from "@/lib/sydney-time";
import { queryKeys } from "@/lib/query/keys";

// Source: docs/specs/2026-11-10-access-control.md - "Audit log" (actor oid or
// `system`; target omitted only on a denied attempt, which carries the refusal
// code; timestamps UTC; before/after snapshots are not displayed), "Range,
// pages and search" (T-AD1, T-AD2: dateFrom/dateTo, newest first by default,
// 50 a page with an opaque cursor, `q` 2-100, `searchedTo`), Design System -
// "Audit, round 4" (T-AD4), Rule 20.1 (UTC).
const MIN_QUERY = 2;
type Step = { cursor: string; start: number };
const RESULT_LABELS: Record<AuditRecord["result"], string> = {
  success: "Success",
  failed: "Failed",
  denied: "Denied",
};

const SORT_COLUMNS = ["time"] as const;

export function AuditLogSection() {
  const { keyParts, query: rangeQuery } = useUrlRange();
  const [sortParams] = useQueryStates(SORT_PARAMS);
  const { dir } = readSort(
    sortParams.sort,
    sortParams.dir,
    "time",
    SORT_COLUMNS,
    "desc",
  );
  const [{ q }] = useQueryStates({ q: parseAsString });
  const trimmed = q?.trim() ?? "";
  const term = trimmed.length >= MIN_QUERY ? trimmed : null;
  const resetKey = [...keyParts, dir, term ?? ""].join("|");
  // The cursor trail is component state; a new range, direction or search
  // starts again from the first page.
  const [trailState, setTrailState] = useState<{
    key: string;
    trail: Step[];
  }>({ key: resetKey, trail: [{ cursor: "", start: 1 }] });
  const trail =
    trailState.key === resetKey ? trailState.trail : [{ cursor: "", start: 1 }];
  const step = trail[trail.length - 1] as Step;
  const query = useQuery({
    queryKey: queryKeys.access.audit(resetKey, step.cursor),
    queryFn: () =>
      fetchApi(
        `/api/audit?${rangeQuery}&dir=${dir}${term ? `&q=${encodeURIComponent(term)}` : ""}${step.cursor ? `&cursor=${encodeURIComponent(step.cursor)}` : ""}`,
        AuditViewPageSchema,
      ),
    placeholderData: keepPreviousData,
  });
  const directory = useIdentityDirectory();
  const page = sectionData(query);
  const names = directoryOf(directory.data);
  const records = page?.items ?? [];
  const go = (next: Step[]) => setTrailState({ key: resetKey, trail: next });
  const forward = () => {
    if (page?.cursor === undefined) return;
    go([...trail, { cursor: page.cursor, start: step.start + records.length }]);
  };
  const searchedTo = page?.cursor !== undefined ? page.searchedTo : undefined;

  return (
    <div className="flex flex-col gap-4">
      {page === undefined || directory.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : records.length === 0 && page.cursor === undefined ? (
        <EmptyState
          title={term ? "Nothing matches." : "No audit records in this range."}
        />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHeader
                  sortKey="time"
                  sortKeys={SORT_COLUMNS}
                  defaultKey="time"
                  defaultDir="desc"
                >
                  Time
                </SortableHeader>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map((record) => (
                <TableRow
                  key={`${record.timestamp}|${record.requestId}|${record.action}|${record.target?.id ?? ""}`}
                >
                  <TableCell className="font-mono">
                    {formatSydneyTimeSeconds(record.timestamp)}
                  </TableCell>
                  <TableCell>{personName(names, record.actor)}</TableCell>
                  <TableCell className="font-mono">{record.action}</TableCell>
                  <TableCell>
                    {record.target
                      ? `${record.target.type}: ${record.target.id}`
                      : "None"}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge
                        variant={
                          record.result === "success"
                            ? "outline"
                            : "destructive"
                        }
                      >
                        {RESULT_LABELS[record.result]}
                      </Badge>
                      {record.code ? (
                        <span className="text-muted-foreground text-xs">
                          {record.code}
                        </span>
                      ) : null}
                      {record.category === "security" ? (
                        <Badge variant="outline">Security</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <CursorPager
            firstRow={step.start}
            lastRow={step.start + records.length - 1}
            hasPrevious={trail.length > 1}
            hasNext={page.cursor !== undefined}
            onPrevious={() => go(trail.slice(0, -1))}
            onNext={forward}
            searchedTo={searchedTo}
            onContinue={forward}
            busy={query.isFetching}
          />
        </>
      )}
    </div>
  );
}
