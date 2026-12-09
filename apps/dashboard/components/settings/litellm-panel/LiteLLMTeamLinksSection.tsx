"use client";

import { OrgUnitsSchema } from "@llm-usage-lens/shared";
import { useQuery } from "@tanstack/react-query";
import { useQueryStates } from "nuqs";
import Link from "next/link";
import { useState } from "react";

import { TeamLinksSchema } from "@/components/settings/litellm-panel/keys";
import { LiteLLMTeamMembersPanel } from "@/components/settings/litellm-panel/LiteLLMTeamMembersPanel";
import { PanelSkeleton } from "@/components/settings/litellm-panel/PanelSkeleton";
import { SpendSourceTable } from "@/components/settings/litellm-panel/SpendSourceTable";
import {
  TeamLinkForm,
  type AppTeamChoices,
  type LiteLLMTeamList,
} from "@/components/settings/litellm-panel/TeamLinkForm";
import { TeamLinkNewTeamForm } from "@/components/settings/litellm-panel/TeamLinkNewTeamForm";
import { TeamLinkRow } from "@/components/settings/litellm-panel/TeamLinkRow";
import { EmptyState } from "@/components/display/EmptyState";
import { SectionBoundary } from "@/components/display/SectionBoundary";
import { OrgResetCell } from "@/components/budget-resets/BudgetResetCount";
import { useUrlRange } from "@/components/litellm/use-litellm-query";
import { SearchInput } from "@/components/table/SearchInput";
import {
  SORT_PARAMS,
  SortableHeader,
  readSort,
} from "@/components/tables/SortableHeader";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchApi } from "@/lib/query/fetch-api";
import { sectionData } from "@/lib/query/section-data";
import { queryKeys } from "@/lib/query/keys";

const TEAM_SORT_COLUMNS = ["team"] as const;

// Management -> LiteLLM -> LiteLLM teams (D3, 2026-11-17): the link rows, the
// LiteLLM teams table with a Members action (RS2), a "Spend source" table for
// the app teams linked to a LiteLLM team only (LF1 D-LF3, 2026-11-18), and the
// link / New LiteLLM team forms, which still choose from every app team.
// `canCreateTeam` is Admin only (LD24); `canEdit` is Admin and org-admin.
export function LiteLLMTeamLinksSection({
  canEdit,
  canCreateTeam = false,
}: {
  canEdit: boolean;
  canCreateTeam?: boolean;
}) {
  const [term, setTerm] = useState("");
  const [sortParams] = useQueryStates(SORT_PARAMS);
  const { keyParts } = useUrlRange();
  const resetRange = { dateFrom: keyParts[0], dateTo: keyParts[1] };
  const [openTeam, setOpenTeam] = useState<string | null>(null);
  const query = useQuery({
    queryKey: queryKeys.litellm.teamLinks,
    queryFn: () => fetchApi("/api/litellm/team-links", TeamLinksSchema),
  });

  const orgUnits = useQuery({
    queryKey: queryKeys.access.orgUnits,
    queryFn: () => fetchApi("/api/access/org-units", OrgUnitsSchema),
    enabled: canEdit || canCreateTeam,
  });

  // The read's error reaches the section boundary (Rule 40.4, 60.17).
  const data = sectionData(query);
  if (data === undefined) return <PanelSkeleton />;

  const appTeams: AppTeamChoices = orgUnits.data
    ? { state: "ready", teams: orgUnits.data.teams }
    : { state: "unavailable" };
  const litellmTeams: LiteLLMTeamList =
    data.litellmTeams !== undefined
      ? { state: "ready", teams: data.litellmTeams }
      : data.configured === false
        ? { state: "not-configured" }
        : { state: "unavailable" };
  const teamSort = readSort(
    sortParams.sort,
    sortParams.dir,
    "",
    TEAM_SORT_COLUMNS,
  );
  const sortedTeams =
    litellmTeams.state === "ready"
      ? teamSort.key === "team"
        ? [...litellmTeams.teams].sort(
            (a, b) =>
              (teamSort.dir === "asc" ? 1 : -1) *
              a.alias.localeCompare(b.alias),
          )
        : litellmTeams.teams
      : [];
  const needle = term.trim().toLowerCase();
  const matches = (...fields: (string | undefined)[]) =>
    fields.some((f) => f?.toLowerCase().includes(needle));
  const appTeamName = (teamId: string) =>
    data.appTeams?.find((t) => t.teamId === teamId)?.teamName;
  const aliasOf = (litellmTeamId: string) =>
    litellmTeams.state === "ready"
      ? litellmTeams.teams.find((t) => t.litellmTeamId === litellmTeamId)?.alias
      : undefined;
  const linkedAppTeamId = (litellmTeamId: string) =>
    data.items.find((l) => l.litellmTeamId === litellmTeamId)?.teamId;
  const items = data.items.filter((link) =>
    matches(
      link.teamId,
      link.litellmTeamId,
      appTeamName(link.teamId),
      aliasOf(link.litellmTeamId),
    ),
  );
  const shownTeams = sortedTeams.filter((team) =>
    matches(
      team.alias,
      team.litellmTeamId,
      ...data.items
        .filter((l) => l.litellmTeamId === team.litellmTeamId)
        .flatMap((l) => [l.teamId, appTeamName(l.teamId)]),
    ),
  );
  return (
    <div className="flex max-w-[72ch] flex-col gap-3">
      {data.items.length === 0 ? (
        <div role="status">
          <EmptyState
            size="sm"
            title="No LiteLLM team is linked yet."
            description={
              canEdit
                ? "Linking a dashboard team to a LiteLLM team shows that team's LiteLLM spend, budget and members in the dashboard. The form below links one."
                : "An Admin or org-admin links teams."
            }
          />
        </div>
      ) : null}
      <SearchInput
        label="Search teams"
        maxLength={100}
        delayMs={0}
        value={term}
        onChange={setTerm}
      />
      {items.length === 0 ? (
        data.items.length === 0 ? null : (
          <p className="text-muted-foreground text-sm">No matching teams</p>
        )
      ) : (
        <ul className="divide-border divide-y">
          {items.map((link) => (
            <TeamLinkRow key={link.teamId} link={link} canEdit={canEdit} />
          ))}
        </ul>
      )}
      {litellmTeams.state === "ready" && litellmTeams.teams.length === 0 ? (
        <EmptyState size="sm" title="No LiteLLM teams." />
      ) : null}
      {litellmTeams.state === "ready" && litellmTeams.teams.length > 0 ? (
        <>
          <Table>
            <TableCaption className="sr-only">LiteLLM teams</TableCaption>
            <TableHeader>
              <TableRow>
                <SortableHeader sortKey="team" sortKeys={TEAM_SORT_COLUMNS}>
                  LiteLLM team
                </SortableHeader>
                <TableHead>Members</TableHead>
                <TableHead>Budget resets</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shownTeams.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3} className="text-muted-foreground">
                    No matching teams
                  </TableCell>
                </TableRow>
              ) : null}
              {shownTeams.map((team) => (
                <TableRow key={team.litellmTeamId}>
                  <TableCell>
                    <Link
                      className="text-link underline-offset-4 hover:underline"
                      href={`/dashboard/manage/litellm/teams/${encodeURIComponent(team.litellmTeamId)}`}
                    >
                      {team.alias}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Members of ${team.alias}`}
                      aria-pressed={openTeam === team.litellmTeamId}
                      onClick={() =>
                        setOpenTeam(
                          openTeam === team.litellmTeamId
                            ? null
                            : team.litellmTeamId,
                        )
                      }
                    >
                      Members
                    </Button>
                  </TableCell>
                  <TableCell>
                    {linkedAppTeamId(team.litellmTeamId) ? (
                      <OrgResetCell
                        teamId={linkedAppTeamId(team.litellmTeamId) ?? ""}
                        range={resetRange}
                      />
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {litellmTeams.teams.find((t) => t.litellmTeamId === openTeam) ? (
            <SectionBoundary
              key={openTeam}
              title={`members of ${
                litellmTeams.teams.find((t) => t.litellmTeamId === openTeam)
                  ?.alias ?? ""
              }`}
            >
              <LiteLLMTeamMembersPanel
                litellmTeamId={openTeam ?? ""}
                teamName={
                  litellmTeams.teams.find((t) => t.litellmTeamId === openTeam)
                    ?.alias ?? ""
                }
                canReset={canEdit}
              />
            </SectionBoundary>
          ) : null}
        </>
      ) : null}
      <SpendSourceTable appTeams={data.appTeams} />
      {canEdit && orgUnits.isPending ? <PanelSkeleton /> : null}
      {canEdit && !orgUnits.isPending ? (
        <TeamLinkForm
          links={data.items}
          appTeams={appTeams}
          litellmTeams={litellmTeams}
        />
      ) : null}
      {canCreateTeam && !orgUnits.isPending ? (
        <TeamLinkNewTeamForm links={data.items} appTeams={appTeams} />
      ) : null}
    </div>
  );
}
