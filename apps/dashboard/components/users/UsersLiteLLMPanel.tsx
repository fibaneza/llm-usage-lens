"use client";

import {
  LiteLLMUserSearchResponseSchema,
  UsersListResponseSchema,
} from "@llm-usage-lens/shared";
import { Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatUsd } from "@/components/charts/chart-data";
import { EmptyState } from "@/components/display/EmptyState";
import { SectionBoundary } from "@/components/display/SectionBoundary";
import {
  NotConfigured,
  Unavailable,
} from "@/components/litellm/LiteLLMSection";
import {
  useLiteLLMQuery,
  useLiteLLMQueryState,
} from "@/components/litellm/use-litellm-query";
import { SearchInput } from "@/components/table/SearchInput";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";

const SPEND_HEADER = "Spend (LiteLLM-reported, total to date)";
const HIDDEN = "Hidden";
// LiteLLM spec - Reads, searchUsers: two characters at least, 100 at most;
// the same debounce as Management -> LiteLLM -> LiteLLM users.
const MIN_TERM = 2;
const MAX_TERM = 100;
const DEBOUNCE_MS = 500;
const PAGE_SIZE = 25;

type PanelUser = {
  key: string;
  email: string;
  teams: Array<{ teamId: string; teamName: string }>;
  spend?: number | undefined;
};

// Design System -- Source panels, Cost by user (M5-D4; search, user
// 2026-12-09); LD23 (the cap hides spend).
export function UsersLiteLLMPanel() {
  const [page, setPage] = useState(1);
  const [input, setInput] = useState("");
  const result = useLiteLLMQuery(
    ["users", "all", String(page)],
    `/api/litellm/users?page=${page}`,
    UsersListResponseSchema,
  );

  if (result.status === "unavailable") return <Unavailable />;
  if (result.data.configured === false) return <NotConfigured />;
  const { hasMore } = result.data;
  const users = result.data.users.flatMap((row) =>
    row.litellmUser ? [{ key: row.key, ...row.litellmUser }] : [],
  );
  if (users.length === 0 && page === 1) {
    return (
      <>
        <EmptyState icon={Users} title="No LiteLLM users" />
        <PersonPointer />
      </>
    );
  }

  const trimmed = input.trim();
  const term = trimmed.length >= MIN_TERM ? trimmed : "";

  return (
    <div className="flex flex-col gap-3">
      <PersonPointer />
      <div className="flex flex-col gap-1">
        <SearchInput
          label="Search LiteLLM users"
          placeholder="Email or user id"
          maxLength={MAX_TERM}
          delayMs={DEBOUNCE_MS}
          value={input}
          onChange={(value) => {
            setInput(value);
            setPage(1);
          }}
        />
        {trimmed.length === 1 ? (
          <p className="text-muted-foreground text-sm">
            Type at least 2 characters
          </p>
        ) : null}
      </div>
      {term ? (
        <SectionBoundary title="the LiteLLM user search" resetKeys={[term]}>
          <SearchResults term={term} />
        </SectionBoundary>
      ) : (
        <>
          <UsersRows users={users} />
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span className="text-cell text-muted-foreground">Page {page}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={!hasMore}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// With q the route answers the search shape, one page, no paging (D-LF1).
// Not suspending, so the search box keeps focus while a term loads.
function SearchResults({ term }: { term: string }) {
  const params = new URLSearchParams({
    q: term,
    page: "1",
    pageSize: String(PAGE_SIZE),
  });
  const query = useLiteLLMQueryState(
    ["users", "search", term],
    `/api/litellm/users?${params.toString()}`,
    LiteLLMUserSearchResponseSchema,
  );
  if (query.isPending) return <Skeleton className="h-24 w-full" />;
  if (query.isError) throw query.error;
  if (query.data.status !== "ok") return <Unavailable />;
  if (query.data.data.configured === false) return <NotConfigured />;
  const users = query.data.data.users.map((u) => ({ key: u.userId, ...u }));
  if (users.length === 0) {
    return <EmptyState size="sm" title="No LiteLLM users match your search." />;
  }
  return <UsersRows users={users} />;
}

function UsersRows({ users }: { users: PanelUser[] }) {
  const isMobile = useIsMobile();
  const capped = users.some((u) => u.spend === undefined);
  const spendText = (spend: number | undefined) =>
    spend === undefined ? HIDDEN : formatUsd(spend);

  return (
    <>
      {capped ? (
        <p role="note" className="text-cell text-muted-foreground">
          Per-user spend is hidden by the Organisation cap.
        </p>
      ) : null}
      {isMobile ? (
        <ul aria-label="LiteLLM users" className="flex flex-col gap-2">
          {users.map((u) => (
            <li
              key={u.key}
              className="rounded-card border-border flex flex-col gap-1 border p-3"
            >
              <span className="text-sm font-medium">{u.email}</span>
              <span className="text-cell text-muted-foreground">
                {u.teams.map((t) => t.teamName).join(", ") || "No teams"}
              </span>
              <span className="text-cell">
                {SPEND_HEADER}: {spendText(u.spend)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <Table>
          <TableCaption className="sr-only">LiteLLM users</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Teams</TableHead>
              <TableHead className="text-right">{SPEND_HEADER}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => (
              <TableRow key={u.key}>
                <TableCell>{u.email}</TableCell>
                <TableCell>
                  {u.teams.map((t) => t.teamName).join(", ") || "No teams"}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {spendText(u.spend)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function PersonPointer() {
  return (
    <p className="text-cell text-muted-foreground max-w-[72ch]">
      The range figure for one person is under{" "}
      <Link
        href="/dashboard/manage/litellm/users"
        prefetch={false}
        className="text-link underline underline-offset-4"
      >
        Management → LiteLLM → LiteLLM users
      </Link>
      .
    </p>
  );
}
