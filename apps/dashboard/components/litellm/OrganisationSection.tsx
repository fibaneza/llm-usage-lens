"use client";

import Link from "next/link";
import { useQueryStates } from "nuqs";
import { useMemo } from "react";

import { formatUsd } from "@/components/charts/chart-data";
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
import { cn } from "@/lib/utils";
import { LiteLLMOrgResponseSchema } from "@llm-usage-lens/shared";

import { EmptyState } from "@/components/display/EmptyState";
import { Empty, Unavailable } from "./LiteLLMSection";
import { OrgModelsTable } from "./organisation/OrgModelsTable";
import { OrgSpendPanel } from "./organisation/OrgSpendPanel";
import { ShareValue, shareOf } from "./organisation/ShareValue";
import { formatCount } from "./organisation/format";
import { OrgUsageTiles } from "./organisation/OrgUsageTiles";
import { sortRows, type SortValue } from "./organisation/sort";
import { useLiteLLMQuery, useUrlRange } from "./use-litellm-query";

const NUMERIC = "text-right font-mono tabular-nums";

type OrgData = ReturnType<typeof LiteLLMOrgResponseSchema.parse>;

const teamPageHref = (teamId: string) =>
  `/dashboard/manage/team/${encodeURIComponent(teamId)}`;
const litellmTeamHref = (litellmTeamId: string) =>
  `/dashboard/manage/litellm/teams/${encodeURIComponent(litellmTeamId)}`;
const LINK = "text-link underline-offset-4 hover:underline";

type OrgTeam = OrgData["litellmTeams"][number];

function TeamName({ team }: { team: OrgTeam }) {
  return (
    <Link className={LINK} href={litellmTeamHref(team.litellmTeamId)}>
      {team.alias ?? team.litellmTeamId}
    </Link>
  );
}

const TEAMS_URL_KEYS = { sort: "teamsSort", dir: "teamsDir" } as const;

// Design System -- "Sorting the Organisation tables (unit OS1)", OS-D3: "No
// limit" is above every amount; "unlinked" is a missing value.
const TEAM_COLUMNS: Record<
  string,
  (team: OrgTeam, totalSpend: number) => SortValue
> = {
  alias: (t) => t.alias ?? t.litellmTeamId,
  spend: (t) => t.spend,
  share: (t, total) => shareOf(t.spend, total) ?? null,
  requests: (t) => t.requests ?? null,
  tokens: (t) => t.tokens ?? null,
  budget: (t) => t.maxBudget ?? Infinity,
  members: (t) => t.memberCount,
  appTeam: (t) => t.linkedAppTeam?.teamName ?? null,
};
const TEAM_SORT_KEYS = Object.keys(TEAM_COLUMNS);

const ABSENT = "—";
const HIDE_BELOW_LG = "hidden lg:table-cell";

const TEAM_HEADERS: readonly [string, string, string?][] = [
  ["alias", "Alias"],
  ["spend", "Spend", "text-right"],
  ["share", "Share", "text-right"],
  ["requests", "Requests", cn("text-right", HIDE_BELOW_LG)],
  ["tokens", "Tokens", cn("text-right", HIDE_BELOW_LG)],
  ["budget", "Budget", "text-right"],
  ["members", "Members", "text-right"],
  ["appTeam", "App team"],
];

const countOf = (value: number | undefined) =>
  value === undefined ? ABSENT : formatCount(value);

function AppTeam({ team }: { team: OrgTeam }) {
  return team.linkedAppTeam ? (
    <Link className={LINK} href={teamPageHref(team.linkedAppTeam.teamId)}>
      {team.linkedAppTeam.teamName}
    </Link>
  ) : (
    <>unlinked</>
  );
}

// Organisation tab (LiteLLM spec -- Views by role; App Teams spec --
// Organisation view): the headline total is the LiteLLM teams' total (AT5),
// then the LiteLLM teams table (the App teams table was removed, 2026-11-25,
// T-LP2). LiteLLM-reported figures (LT8).
export function OrganisationSection() {
  const isMobile = useIsMobile();
  const { keyParts, query } = useUrlRange();
  const [sortParams] = useQueryStates(SORT_PARAMS, { urlKeys: TEAMS_URL_KEYS });
  const result = useLiteLLMQuery(
    ["org", ...keyParts],
    `/api/litellm/org?${query}`,
    LiteLLMOrgResponseSchema,
  );
  const teamsData = result.status === "unavailable" ? null : result.data;
  const totalSpend = teamsData?.totals.spend ?? 0;
  const rawTeams = teamsData?.litellmTeams;
  const sortedTeams = useMemo(() => {
    const current = readSort(
      sortParams.sort,
      sortParams.dir,
      "",
      TEAM_SORT_KEYS,
    );
    return sortRows(rawTeams ?? [], {
      key: current.key === "" ? null : current.key,
      dir: current.dir,
      columns: Object.fromEntries(
        Object.entries(TEAM_COLUMNS).map(([k, read]) => [
          k,
          (t: OrgTeam) => read(t, totalSpend),
        ]),
      ),
      name: (t) => t.alias ?? t.litellmTeamId,
      id: (t) => t.litellmTeamId,
    });
  }, [rawTeams, sortParams.sort, sortParams.dir, totalSpend]);
  if (result.status === "unavailable") return <Unavailable />;
  const {
    configured,
    totals,
    daily,
    dailyByTeam,
    dailyByModel,
    otherModels,
    dailyUnattributed,
    litellmTeams,
  } = result.data;
  if (configured && litellmTeams.length === 0) {
    return <EmptyState size="sm" title="No teams" />;
  }
  return (
    <div className="flex flex-col gap-4">
      {configured ? (
        <>
          <OrgUsageTiles totals={totals} />
          <OrgSpendPanel
            daily={daily}
            dailyByTeam={dailyByTeam}
            dailyByModel={dailyByModel}
            otherModels={otherModels}
            dailyUnattributed={dailyUnattributed}
            dateFrom={keyParts[0]}
            dateTo={keyParts[1]}
          />
          <OrgModelsTable
            dailyByModel={dailyByModel}
            otherModels={otherModels}
            totalSpend={totals.spend}
          />
        </>
      ) : null}
      {!configured ? (
        <Empty>LiteLLM not configured</Empty>
      ) : isMobile ? (
        <ul role="list" aria-label="LiteLLM teams" className="space-y-3">
          {sortedTeams.map((team) => (
            <li
              key={team.litellmTeamId}
              className="bg-card text-card-foreground rounded-card space-y-3 border p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 font-medium break-words">
                  <TeamName team={team} />
                </div>
                <div className="shrink-0 text-base font-semibold">
                  <span className="sr-only">Spend</span>
                  <span className="font-mono tabular-nums">
                    {formatUsd(team.spend)}
                  </span>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Budget</dt>
                  <dd className="font-mono tabular-nums">
                    {team.maxBudget === null
                      ? "No limit"
                      : formatUsd(team.maxBudget)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Share</dt>
                  <dd className="font-mono tabular-nums">
                    <ShareValue
                      share={shareOf(team.spend, totals.spend)}
                      bar={false}
                    />
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Requests</dt>
                  <dd className="font-mono tabular-nums">
                    {countOf(team.requests)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Tokens</dt>
                  <dd className="font-mono tabular-nums">
                    {countOf(team.tokens)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Members</dt>
                  <dd className="font-mono tabular-nums">{team.memberCount}</dd>
                </div>
                <div className="col-span-2 min-w-0">
                  <dt className="text-muted-foreground text-xs">App team</dt>
                  <dd>
                    <AppTeam team={team} />
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <Table>
          <TableCaption className="mt-0 mb-2 text-left">
            LiteLLM teams
          </TableCaption>
          <TableHeader>
            <TableRow>
              {TEAM_HEADERS.map(([key, label, className]) => (
                <SortableHeader
                  key={key}
                  sortKey={key}
                  sortKeys={TEAM_SORT_KEYS}
                  urlKeys={TEAMS_URL_KEYS}
                  {...(className ? { className } : {})}
                >
                  {label}
                </SortableHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedTeams.map((team) => (
              <TableRow key={team.litellmTeamId}>
                <TableCell>
                  <TeamName team={team} />
                </TableCell>
                <TableCell className={NUMERIC}>
                  {formatUsd(team.spend)}
                </TableCell>
                <TableCell className={NUMERIC}>
                  <ShareValue share={shareOf(team.spend, totals.spend)} bar />
                </TableCell>
                <TableCell className={cn(NUMERIC, HIDE_BELOW_LG)}>
                  {countOf(team.requests)}
                </TableCell>
                <TableCell className={cn(NUMERIC, HIDE_BELOW_LG)}>
                  {countOf(team.tokens)}
                </TableCell>
                <TableCell className={NUMERIC}>
                  {team.maxBudget === null
                    ? "No limit"
                    : formatUsd(team.maxBudget)}
                </TableCell>
                <TableCell className={NUMERIC}>{team.memberCount}</TableCell>
                <TableCell>
                  <AppTeam team={team} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
