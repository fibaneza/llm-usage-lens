"use client";

import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useMemo } from "react";
import type { z } from "zod";

import { formatUsd } from "@/components/charts/chart-data";
import { ChartLegend } from "@/components/charts/ChartLegend";
import { LazySpendTimelineChart } from "@/components/charts/LazyCharts";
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
import type { LiteLLMOrgDailyRowSchema } from "@llm-usage-lens/shared";

import { formatCount, weeklyBuckets } from "./format";
import { OptionGroup } from "./OptionGroup";
import { sortRows } from "./sort";
import { bucketed, daysOf, valuesOf } from "./timeline";

type LiteLLMOrgDailyRow = z.infer<typeof LiteLLMOrgDailyRowSchema>;

type DailyByTeam = {
  litellmTeamId: string;
  alias: string | null;
  daily: readonly LiteLLMOrgDailyRow[];
};

type DailyByModel = {
  name: string;
  daily: readonly LiteLLMOrgDailyRow[];
};

type OrgSpendPanelProps = {
  daily: readonly LiteLLMOrgDailyRow[];
  dailyByTeam?: readonly DailyByTeam[] | undefined;
  dailyByModel?: readonly DailyByModel[] | undefined;
  otherModels?:
    | { count: number; daily: readonly LiteLLMOrgDailyRow[] }
    | undefined;
  dailyUnattributed?: readonly LiteLLMOrgDailyRow[] | undefined;
  dateFrom: string;
  dateTo: string;
};

const METRICS = ["spend", "tokens", "requests"] as const;
const BUCKETS = ["daily", "weekly"] as const;
const BREAKDOWNS = ["total", "team", "model"] as const;
const VIEWS = ["chart", "table"] as const;

const PARAMS = {
  metric: parseAsStringLiteral(METRICS).withDefault("spend"),
  by: parseAsStringLiteral(BREAKDOWNS).withDefault("total"),
  view: parseAsStringLiteral(VIEWS).withDefault("chart"),
  bucket: parseAsStringLiteral(BUCKETS).withDefault("daily"),
};

type Metric = (typeof METRICS)[number];

const METRIC_LABEL: Record<Metric, string> = {
  spend: "Spend",
  tokens: "Tokens",
  requests: "Requests",
};

const BY_SUFFIX = { total: "", team: " by team", model: " by model" } as const;
const TOP_TEAMS = 7;
const TOP_MODELS = 8;
const BY_SUBTITLE = {
  total: "",
  team: ` by team, ${TOP_TEAMS} largest stacked`,
  model: ` by model, ${TOP_MODELS} largest stacked`,
} as const;
const TABLE_URL_KEYS = { sort: "tableSort", dir: "tableDir" } as const;
const NUMERIC = "text-right font-mono tabular-nums";

type Series = {
  key: string;
  label: string;
  colorVar: string;
  pattern?: "hatch";
  title?: string;
  values: Record<string, number>;
};

const sumOf = (values: Record<string, number>) =>
  Object.values(values).reduce((a, b) => a + b, 0);

function teamSeries(teams: readonly DailyByTeam[], metric: Metric): Series[] {
  const ranked = teams
    .map((team) => ({
      key: team.litellmTeamId,
      label: team.alias ?? team.litellmTeamId,
      values: valuesOf(team.daily, metric),
    }))
    .sort((a, b) => sumOf(b.values) - sumOf(a.values));
  const series: Series[] = ranked.slice(0, TOP_TEAMS).map((team, i) => ({
    ...team,
    colorVar: `--color-team-${i + 1}`,
  }));
  const rest = ranked.slice(TOP_TEAMS);
  if (rest.length > 0) {
    const values: Record<string, number> = {};
    for (const team of rest) {
      for (const [date, value] of Object.entries(team.values)) {
        values[date] = (values[date] ?? 0) + value;
      }
    }
    series.push({
      key: "other-teams",
      label: "Other teams",
      colorVar: "--color-team-8",
      values,
    });
  }
  return series;
}

function addInto(
  target: Record<string, number>,
  source: Record<string, number>,
) {
  for (const [date, value] of Object.entries(source)) {
    target[date] = (target[date] ?? 0) + value;
  }
}

// Design System -- LiteLLM Organisation spend chart, "By model" (unit OC3,
// T-OC16): position from the answer's order, never re-ranked by the metric.
function modelSeries(
  names: readonly DailyByModel[],
  otherModels: OrgSpendPanelProps["otherModels"],
  unattributed: readonly LiteLLMOrgDailyRow[],
  metric: Metric,
): Series[] {
  const series: Series[] = names.slice(0, TOP_MODELS).map((m, i) => ({
    key: `model-${i + 1}`,
    label: m.name === "" ? "(no model name)" : m.name,
    title: m.name === "" ? "(no model name)" : m.name,
    colorVar: `--color-llm-model-${i + 1}`,
    values: valuesOf(m.daily, metric),
  }));
  const rest = names.slice(TOP_MODELS);
  const count = rest.length + (otherModels?.count ?? 0);
  if (count > 0) {
    const values: Record<string, number> = {};
    for (const m of rest) addInto(values, valuesOf(m.daily, metric));
    addInto(values, valuesOf(otherModels?.daily ?? [], metric));
    series.push({
      key: "other-models",
      label: `Other models (${count})`,
      colorVar: "--color-llm-model-other",
      values,
    });
  }
  const values = valuesOf(unattributed, metric);
  if (Object.keys(values).length > 0) {
    series.push({
      key: "not-broken-down",
      label: "Not broken down",
      colorVar: "--color-muted-foreground",
      pattern: "hatch",
      values,
    });
  }
  return series;
}

// Design System -- LiteLLM Organisation spend chart (unit OC1, T-OC4): the
// answer arrives as props; the three switches live in the URL.
export function OrgSpendPanel({
  daily,
  dailyByTeam,
  dailyByModel,
  otherModels,
  dailyUnattributed,
  dateFrom,
  dateTo,
}: OrgSpendPanelProps) {
  const [params, setParams] = useQueryStates(PARAMS);
  const [sortParams] = useQueryStates(SORT_PARAMS, { urlKeys: TABLE_URL_KEYS });

  const hasRequests = daily.some((r) => r.requests !== undefined);
  const hasTokens = daily.some((r) => r.tokens !== undefined);
  const hasTeams = (dailyByTeam?.length ?? 0) > 0;
  const hasModels = (dailyByModel?.length ?? 0) > 0;

  const unavailableMetrics = useMemo(() => {
    const set = new Set<Metric>();
    if (!hasRequests) set.add("requests");
    if (!hasTokens) set.add("tokens");
    return set;
  }, [hasRequests, hasTokens]);
  const unavailableBreakdowns = useMemo(
    () =>
      new Set<(typeof BREAKDOWNS)[number]>([
        ...(hasTeams ? [] : (["team"] as const)),
        ...(hasModels ? [] : (["model"] as const)),
      ]),
    [hasTeams, hasModels],
  );
  const noViews = useMemo(() => new Set<(typeof VIEWS)[number]>(), []);
  const noBuckets = useMemo(() => new Set<(typeof BUCKETS)[number]>(), []);

  const metric = unavailableMetrics.has(params.metric)
    ? "spend"
    : params.metric;
  const by = unavailableBreakdowns.has(params.by) ? "total" : params.by;
  const { view } = params;

  const weekly = params.bucket === "weekly";
  const dayList = useMemo(() => daysOf(dateFrom, dateTo), [dateFrom, dateTo]);
  const buckets = useMemo(() => weeklyBuckets(dayList), [dayList]);
  const days = useMemo(
    () => (weekly ? buckets.map((b) => b.key) : dayList),
    [weekly, buckets, dayList],
  );
  const labels = useMemo(
    () =>
      new Map(
        buckets.map((b) => [
          b.key,
          b.part ? `${b.label} (part week)` : b.label,
        ]),
      ),
    [buckets],
  );
  const series = useMemo<Series[]>(() => {
    const daySeries =
      by === "team"
        ? teamSeries(dailyByTeam ?? [], metric)
        : by === "model"
          ? modelSeries(
              dailyByModel ?? [],
              otherModels,
              dailyUnattributed ?? [],
              metric,
            )
          : [
              {
                key: "total",
                label: METRIC_LABEL[metric],
                colorVar: "--color-primary",
                values: valuesOf(daily, metric),
              },
            ];
    return weekly
      ? daySeries.map((s) => ({ ...s, values: bucketed(s.values, buckets) }))
      : daySeries;
  }, [
    by,
    dailyByTeam,
    dailyByModel,
    otherModels,
    dailyUnattributed,
    daily,
    metric,
    weekly,
    buckets,
  ]);

  const format = metric === "spend" ? formatUsd : formatCount;
  const total = series.reduce((sum, s) => sum + sumOf(s.values), 0);
  const label = `${METRIC_LABEL[metric]}${BY_SUFFIX[by]}, ${dateFrom} to ${dateTo} UTC, total ${format(total)}`;
  const subtitle = `${weekly ? "Weekly" : "Daily"} ${METRIC_LABEL[metric].toLowerCase()}${BY_SUBTITLE[by]}`;
  const dayTotal = (day: string) =>
    series.reduce((sum, s) => sum + (s.values[day] ?? 0), 0);
  // Total breakdown: the one series shares the Total column's key, so its own
  // header takes another (Design System -- OS1, OS-D2).
  const seriesSortKey = (s: Series) =>
    by === "total" ? `series-${s.key}` : s.key;
  const tableSortKeys = ["date", "total", ...series.map(seriesSortKey)];
  const tableDays = (() => {
    const shown = days.filter((day) =>
      series.some((s) => s.values[day] !== undefined),
    );
    const current = readSort(
      sortParams.sort,
      sortParams.dir,
      "",
      tableSortKeys,
    );
    const columns: Record<string, (day: string) => string | number | null> = {
      date: (day) => day,
      total: (day) => dayTotal(day),
    };
    for (const s of series) {
      columns[seriesSortKey(s)] = (day) => s.values[day] ?? null;
    }
    return sortRows(shown, {
      key: current.key === "" ? null : current.key,
      dir: current.dir,
      columns,
      name: (day) => day,
      id: (day) => day,
    });
  })();

  return (
    <Panel
      title="Spend over time"
      boundaryTitle="spend over time"
      description="LiteLLM-reported, per UTC day."
    >
      {daily.length === 0 ? (
        <EmptyState size="sm" title="No daily spend reported." />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-muted-foreground text-sm">{subtitle}</p>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <OptionGroup
              label="Metric"
              options={METRICS.map((m) => ({
                value: m,
                label: METRIC_LABEL[m],
              }))}
              value={metric}
              disabled={unavailableMetrics}
              onChange={(next) => void setParams({ metric: next })}
            />
            <OptionGroup
              label="Breakdown"
              options={[
                { value: "total", label: "Total" },
                { value: "team", label: "By team" },
                { value: "model", label: "By model" },
              ]}
              value={by}
              disabled={unavailableBreakdowns}
              onChange={(next) => void setParams({ by: next })}
            />
            <OptionGroup
              label="View"
              options={[
                { value: "chart", label: "Chart" },
                { value: "table", label: "Table" },
              ]}
              value={view}
              disabled={noViews}
              onChange={(next) => void setParams({ view: next })}
            />
            <OptionGroup
              label="Bucket size"
              options={[
                { value: "daily", label: "Daily" },
                { value: "weekly", label: "Weekly" },
              ]}
              value={params.bucket}
              disabled={noBuckets}
              onChange={(next) =>
                void setParams({ bucket: next === "daily" ? null : next })
              }
            />
          </div>
          {view === "chart" ? (
            <div>
              <LazySpendTimelineChart
                days={days}
                series={series}
                format={format}
                label={label}
                labelFor={weekly ? (key) => labels.get(key) ?? key : undefined}
              />
              {by !== "total" ? <ChartLegend items={series} /> : null}
            </div>
          ) : (
            <Table>
              <TableCaption className="mt-0 mb-2 text-left">
                {`${METRIC_LABEL[metric]} per ${weekly ? "week" : "day"}`}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <SortableHeader
                    sortKey="date"
                    sortKeys={tableSortKeys}
                    urlKeys={TABLE_URL_KEYS}
                  >
                    {weekly ? "Week (UTC)" : "Date (UTC)"}
                  </SortableHeader>
                  {series.map((s) => (
                    <SortableHeader
                      key={s.key}
                      sortKey={seriesSortKey(s)}
                      sortKeys={tableSortKeys}
                      urlKeys={TABLE_URL_KEYS}
                      className="text-right"
                    >
                      {s.label}
                    </SortableHeader>
                  ))}
                  <SortableHeader
                    sortKey="total"
                    sortKeys={tableSortKeys}
                    urlKeys={TABLE_URL_KEYS}
                    className="text-right"
                  >
                    Total
                  </SortableHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tableDays.map((day) => (
                  <TableRow key={day}>
                    <TableCell className="font-mono tabular-nums">
                      {weekly ? (labels.get(day) ?? day) : day}
                    </TableCell>
                    {series.map((s) => (
                      <TableCell key={s.key} className={NUMERIC}>
                        {s.values[day] === undefined
                          ? "—"
                          : format(s.values[day])}
                      </TableCell>
                    ))}
                    <TableCell className={NUMERIC}>
                      {format(dayTotal(day))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}
    </Panel>
  );
}
