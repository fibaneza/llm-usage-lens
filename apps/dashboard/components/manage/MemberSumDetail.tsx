"use client";

import type { MemberSumSchema } from "@llm-usage-lens/shared";
import { useQueryStates } from "nuqs";
import type { z } from "zod";

import { formatUsd } from "@/components/charts/chart-data";
import {
  MEMBER_SORT_COLUMNS,
  ROLE_LABEL,
  sortMembers,
} from "@/components/litellm/team/member-sort";
import {
  SORT_PARAMS,
  SortableHeader,
} from "@/components/tables/SortableHeader";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatSydneyDate } from "@/lib/sydney-time";

export type MemberSum = z.infer<typeof MemberSumSchema>;

// App Teams spec - Member sum step 4: coverage is always shown.
export function coverageText(coverage: MemberSum["coverage"]): string {
  return `${coverage.members} members: ${coverage.matched} matched, ${coverage.unmatched} not in LiteLLM, ${coverage.pending} pending`;
}

// App Teams spec - Why the figures differ.
export function FiguresDiffer() {
  return (
    <ul className="text-cell text-muted-foreground flex max-w-[72ch] list-disc flex-col gap-1 pl-5">
      <li>
        The LiteLLM team figure is everything spent through that LiteLLM
        team&apos;s keys, including keys owned by nobody in the app team.
      </li>
      <li>
        The sum of members is everything each app member spent through the
        gateway, in any LiteLLM team and on personal keys.
      </li>
      <li>
        Membership is read as it is now. A person who moved app team carries
        their earlier spend to the new team for any date range.
      </li>
    </ul>
  );
}

const URL_KEYS = { sort: "msort", dir: "mdir" } as const;
const COLUMN_KEYS = MEMBER_SORT_COLUMNS.filter((k) => k !== "budget");

// An unmatched member is never shown as $0; a matched member's spend is
// absent while the Organisation cap hides per-user cost (AT3, LD23).
// `teamPageColumns` (opt-in, Design System - Team page member list, TMV-D3
// ruling) adds Role, Joined and the sort for the Team page's Spend panel only.
export function MemberSpendTable({
  members,
  teamPageColumns = false,
}: Pick<MemberSum, "members"> & { teamPageColumns?: boolean }) {
  const [params] = useQueryStates(SORT_PARAMS, { urlKeys: URL_KEYS });
  const rows = teamPageColumns
    ? sortMembers(
        members.map((m) => ({ ...m, id: m.oid, name: m.name ?? m.oid })),
        params.sort,
        params.dir === "desc" ? "desc" : "asc",
      )
    : members;
  const sortHead = (key: string, label: string, className?: string) => (
    <SortableHeader
      sortKey={key}
      sortKeys={COLUMN_KEYS}
      urlKeys={URL_KEYS}
      {...(className ? { className } : {})}
    >
      {label}
    </SortableHeader>
  );
  return (
    <Table>
      <TableCaption className="mt-0 mb-2 text-left">
        Spend by member
      </TableCaption>
      <TableHeader>
        <TableRow>
          {teamPageColumns ? (
            <>
              {sortHead("member", "Member")}
              {sortHead("role", "Role")}
              {sortHead("joined", "Joined")}
              {sortHead("spend", "Spend", "text-right")}
            </>
          ) : (
            <>
              <TableHead>Member</TableHead>
              <TableHead className="text-right">Spend</TableHead>
            </>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((m) => (
          <TableRow key={m.oid}>
            <TableCell>{m.name ?? m.oid}</TableCell>
            {teamPageColumns ? (
              <>
                <TableCell>{m.role ? ROLE_LABEL[m.role] : "—"}</TableCell>
                <TableCell>
                  {formatSydneyDate(m.joinedAt ?? null, "—")}
                </TableCell>
              </>
            ) : null}
            <TableCell className="text-right font-mono tabular-nums">
              {!m.matched
                ? "not in LiteLLM"
                : m.spend === undefined
                  ? "Hidden until per-user reporting is approved"
                  : formatUsd(m.spend)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
