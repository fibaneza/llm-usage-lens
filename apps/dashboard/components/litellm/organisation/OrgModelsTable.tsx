"use client";

import { useQueryStates } from "nuqs";
import { useMemo } from "react";
import type { z } from "zod";

import { formatUsd } from "@/components/charts/chart-data";
import { EmptyState } from "@/components/display/EmptyState";
import { Panel } from "@/components/display/Panel";
import {
  SORT_PARAMS,
  SortableHeader,
  readSort,
} from "@/components/tables/SortableHeader";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import type { LiteLLMOrgDailyRowSchema } from "@llm-usage-lens/shared";

import { formatCount } from "./format";
import { ShareValue, shareOf } from "./ShareValue";
import { sortRows, type SortValue } from "./sort";

type DailyRow = z.infer<typeof LiteLLMOrgDailyRowSchema>;

type OrgModelsTableProps = {
  dailyByModel?: readonly { name: string; daily: readonly DailyRow[] }[];
  otherModels?: { count: number; daily: readonly DailyRow[] } | undefined;
  totalSpend: number;
};

type Totals = { spend: number; requests: number; tokens: number };
type ModelRow = {
  key: string;
  label: string;
  mark: number | null;
  isName: boolean;
} & Totals;

const NUMERIC = "text-right font-mono tabular-nums";
const COLOURED = 8;
const LISTED = 10;
const URL_KEYS = { sort: "modelsSort", dir: "modelsDir" } as const;

const COLUMNS: Record<string, (row: ModelRow) => SortValue> = {
  model: (r) => r.label,
  spend: (r) => r.spend,
  share: (r) => r.spend,
  requests: (r) => r.requests,
  tokens: (r) => r.tokens,
};
const SORT_KEYS = Object.keys(COLUMNS);
const HEADERS: readonly [string, string, string?][] = [
  ["model", "Model"],
  ["spend", "Spend", "text-right"],
  ["share", "Share", "text-right"],
  ["requests", "Requests", "text-right"],
  ["tokens", "Tokens", "text-right"],
];

function totalOf(rows: readonly DailyRow[]): Totals {
  const sum: Totals = { spend: 0, requests: 0, tokens: 0 };
  for (const row of rows) {
    sum.spend += row.spend;
    sum.requests += row.requests ?? 0;
    sum.tokens += row.tokens ?? 0;
  }
  return sum;
}

// Design System -- LiteLLM Organisation spend chart, "By model" (unit OC3,
// T-OC17): the ten largest names, the rest as one row; the colour mark only on
// the names the chart draws (Chart Colors (Per LiteLLM model name)).
function rowsOf(
  names: readonly { name: string; daily: readonly DailyRow[] }[],
  otherModels: OrgModelsTableProps["otherModels"],
): ModelRow[] {
  const rows: ModelRow[] = names.slice(0, LISTED).map((m, i) => ({
    key: `${i}-${m.name}`,
    label: m.name === "" ? "(no model name)" : m.name,
    mark: i < COLOURED ? i + 1 : null,
    isName: true,
    ...totalOf(m.daily),
  }));
  const rest = names.slice(LISTED);
  const count = rest.length + (otherModels?.count ?? 0);
  if (count > 0) {
    rows.push({
      key: "more",
      label: `${count} more models`,
      mark: null,
      isName: false,
      ...totalOf([
        ...rest.flatMap((m) => m.daily),
        ...(otherModels?.daily ?? []),
      ]),
    });
  }
  return rows;
}

function Name({ row }: { row: ModelRow }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {row.mark === null ? null : (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: `var(--color-llm-model-${row.mark})` }}
        />
      )}
      <span
        title={row.isName ? row.label : undefined}
        className={row.isName ? "truncate font-mono" : undefined}
      >
        {row.label}
      </span>
    </span>
  );
}

export function OrgModelsTable({
  dailyByModel,
  otherModels,
  totalSpend,
}: OrgModelsTableProps) {
  const isMobile = useIsMobile();
  const [params] = useQueryStates(SORT_PARAMS, { urlKeys: URL_KEYS });
  const rows = useMemo(() => {
    const all = rowsOf(dailyByModel ?? [], otherModels);
    const listed = all.filter((r) => r.isName);
    const current = readSort(params.sort, params.dir, "", SORT_KEYS);
    const sorted = sortRows(listed, {
      key: current.key === "" ? null : current.key,
      dir: current.dir,
      columns: COLUMNS,
      name: (r) => r.label,
      id: (r) => r.key,
    });
    return [...sorted, ...all.filter((r) => !r.isName)];
  }, [dailyByModel, otherModels, params.sort, params.dir]);
  const reported = dailyByModel !== undefined && dailyByModel.length > 0;

  return (
    <Panel
      title="Models"
      boundaryTitle="models"
      description="LiteLLM-reported, over the selected range."
    >
      {!reported ? (
        <p className="text-muted-foreground text-sm">Not reported by LiteLLM</p>
      ) : rows.length === 0 ? (
        <EmptyState size="sm" title="No models reported." />
      ) : isMobile ? (
        <ul role="list" aria-label="Models" className="space-y-3">
          {rows.map((row) => (
            <li
              key={row.key}
              className="bg-card text-card-foreground rounded-card space-y-3 border p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 font-medium">
                  <Name row={row} />
                </div>
                <div className="shrink-0 font-mono text-base font-semibold tabular-nums">
                  <span className="sr-only">Spend</span>
                  {formatUsd(row.spend)}
                </div>
              </div>
              <dl className="grid grid-cols-3 gap-x-4 text-sm">
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Share</dt>
                  <dd className="font-mono tabular-nums">
                    <ShareValue
                      share={shareOf(row.spend, totalSpend)}
                      bar={false}
                    />
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Requests</dt>
                  <dd className="font-mono tabular-nums">
                    {formatCount(row.requests)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Tokens</dt>
                  <dd className="font-mono tabular-nums">
                    {formatCount(row.tokens)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <Table>
          <TableCaption className="sr-only">Models</TableCaption>
          <TableHeader>
            <TableRow>
              {HEADERS.map(([key, label, className]) => (
                <SortableHeader
                  key={key}
                  sortKey={key}
                  sortKeys={SORT_KEYS}
                  urlKeys={URL_KEYS}
                  {...(className ? { className } : {})}
                >
                  {label}
                </SortableHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key}>
                <TableCell className="max-w-64">
                  <Name row={row} />
                </TableCell>
                <TableCell className={NUMERIC}>
                  {formatUsd(row.spend)}
                </TableCell>
                <TableCell className={NUMERIC}>
                  <ShareValue share={shareOf(row.spend, totalSpend)} bar />
                </TableCell>
                <TableCell className={NUMERIC}>
                  {formatCount(row.requests)}
                </TableCell>
                <TableCell className={NUMERIC}>
                  {formatCount(row.tokens)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  );
}
