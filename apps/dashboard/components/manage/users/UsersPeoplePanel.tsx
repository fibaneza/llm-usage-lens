"use client";

import {
  DirectoryPageSchema,
  DIRECTORY_SORTS,
  DirectorySortSchema,
  type DirectoryRow,
} from "@llm-usage-lens/shared";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryState, useQueryStates } from "nuqs";
import { useEffect, useState } from "react";
import { z } from "zod";

import { FieldHelp } from "@/components/display/FieldHelp";
import { EmptyState } from "@/components/display/EmptyState";
import { Panel } from "@/components/display/Panel";
import { ResetMemberSpendDialog } from "@/components/litellm/ResetMemberSpendDialog";
import { LiteLLMSyncButton } from "@/components/manage/users/LiteLLMSyncButton";
import { LiteLLMLinkCell } from "@/components/manage/users/LiteLLMLinkCell";
import type { LinkState } from "@/components/manage/users/LiteLLMLinkCell";
import { PersonPlacement } from "@/components/manage/users/PersonPlacement";
import { AddUserDialog } from "@/components/manage/users/AddUserDialog";
import { useLiteLLMQueryState } from "@/components/litellm/use-litellm-query";
import { useOrgUnits } from "@/components/settings/access/access-queries";
import type {
  AccessViewer,
  StepUpActions,
} from "@/components/settings/access/types";
import { Badge } from "@/components/ui/badge";
import {
  SORT_PARAMS,
  SortableHeader,
  readSort,
} from "@/components/tables/SortableHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import type { AddUserSteps } from "@/lib/auth/add-user-steps";
import { ApiRequestError, fetchApi } from "@/lib/query/fetch-api";
import { formatSydneyDate } from "@/lib/sydney-time";
import { queryKeys } from "@/lib/query/keys";

// Source: Design System - Management improvements, Users (D15) and User link
// states (D16); Access Control - API routes (GET /api/identities/directory,
// 25 a page, cursor). The caller's flags come from the server; the routes
// decide every write again.
const EnabledOperationsSchema = z.object({
  enabledOperations: z.array(z.string()),
  configured: z.boolean().default(true),
});

// Create and link follows the LiteLLM edition and the createUser toggle: the
// list route reports the caller's enabledOperations (LiteLLM spec - createUser).
function useCanCreate(): boolean {
  const query = useLiteLLMQueryState(
    ["users-list", "capabilities"],
    "/api/litellm/users?page=1&pageSize=1",
    EnabledOperationsSchema,
  );
  return (
    query.data?.status === "ok" &&
    query.data.data.configured &&
    query.data.data.enabledOperations.includes("createUser")
  );
}

// People and Not signed in yet re-read together after a write (Design System -
// Users, round 4); Add user and Invite also re-read the team lists.
const MIN_TERM = 2;
const DEBOUNCE_MS = 500;
const EMPTY = "—";

// An instant as a Sydney date with its zone label (Rule 20.15).
const day = (iso: string | null | undefined, empty = EMPTY) =>
  formatSydneyDate(iso ?? null, empty);

const METHOD_LABELS: Record<DirectoryRow["authMethod"], string> = {
  entra: "Microsoft Entra",
  password: "Password",
  master: "Master user",
  local: "Local developer",
};

type DirectoryRequest = {
  cursor: string | undefined;
  sort: string;
  dir: string;
  q: string | undefined;
};

async function fetchDirectory(
  { cursor, sort, dir, q }: DirectoryRequest,
  withMatch: boolean,
) {
  const query = (include: boolean) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    else {
      params.set("sort", sort);
      params.set("dir", dir);
    }
    if (include) params.set("include", "litellmMatch");
    if (cursor) params.set("cursor", cursor);
    const text = params.toString();
    return `/api/identities/directory${text ? `?${text}` : ""}`;
  };
  try {
    return await fetchApi(query(withMatch), DirectoryPageSchema);
  } catch (error) {
    // A LiteLLM outage hides only the match suggestions, not the people.
    if (
      withMatch &&
      error instanceof ApiRequestError &&
      error.code === "LITELLM_UNAVAILABLE"
    ) {
      return fetchApi(query(false), DirectoryPageSchema);
    }
    throw error;
  }
}

function linkStateOf(row: DirectoryRow): LinkState | null {
  if (row.litellm.state === "linked") {
    return { state: "linked", litellmUserId: row.litellm.litellmUserId };
  }
  if (row.match) {
    return {
      state: "match",
      litellmUserId: row.match.litellmUserId,
      email: row.match.email,
    };
  }
  return row.match === null ? { state: "none" } : null;
}

function People({
  steps,
  ownOid,
  canCreate,
  litellmConfigured,
  canResetSpend,
  term,
}: {
  steps: AddUserSteps;
  ownOid: string;
  canCreate: boolean;
  litellmConfigured: boolean;
  canResetSpend: boolean;
  term: string | undefined;
}) {
  const [params] = useQueryStates(SORT_PARAMS);
  const parsedSort = DirectorySortSchema.safeParse(params.sort ?? "name");
  const { key, dir } = readSort(
    parsedSort.success ? parsedSort.data : "name",
    params.dir,
    "name",
    DIRECTORY_SORTS,
  );
  const router = useRouter();
  const queryClient = useQueryClient();
  const units = useOrgUnits();
  const directory = useInfiniteQuery({
    queryKey: queryKeys.manageUsers.directoryFor(key, dir, term ?? null),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchDirectory(
        { cursor: pageParam, sort: key, dir, q: term },
        litellmConfigured,
      ),
    getNextPageParam: (page) => page.cursor,
    // A sort change keeps the table (and the focused header button) mounted
    // while page 1 of the new order loads; a new search term does not.
    placeholderData: (previous, previousQuery) =>
      previousQuery && previousQuery.queryKey[5] === (term ?? null)
        ? previous
        : undefined,
  });
  if (directory.isPending) return <Skeleton className="h-48 w-full" />;
  if (directory.isError) throw directory.error;

  const teamNames = new Map(
    (units.data?.teams ?? []).map((team) => [team.id, team.name] as const),
  );
  const rows = directory.data.pages.flatMap((page) => page.items);
  const truncated = directory.data.pages.some((page) => page.truncated);
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.manageUsers.all });

  if (rows.length === 0) {
    return <EmptyState title={term ? "No people match." : "No people yet."} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <Table>
        <TableCaption className="sr-only">People</TableCaption>
        <TableHeader>
          <TableRow>
            <SortableHeader
              sortKey="name"
              sortKeys={DIRECTORY_SORTS}
              defaultKey="name"
            >
              Name
            </SortableHeader>
            <SortableHeader
              sortKey="email"
              sortKeys={DIRECTORY_SORTS}
              defaultKey="name"
            >
              Email
            </SortableHeader>
            <TableHead>
              <span className="inline-flex items-center gap-1">
                Sign-in
                <FieldHelp field="Sign-in">
                  How this person signs in: Microsoft (SSO), a password managed
                  here, or the local developer sign-in.
                </FieldHelp>
              </span>
            </TableHead>
            <SortableHeader
              sortKey="createdAt"
              sortKeys={DIRECTORY_SORTS}
              defaultKey="name"
            >
              Created
            </SortableHeader>
            <SortableHeader
              sortKey="lastSignInAt"
              sortKeys={DIRECTORY_SORTS}
              defaultKey="name"
            >
              Last sign-in
            </SortableHeader>
            <SortableHeader
              sortKey="team"
              sortKeys={DIRECTORY_SORTS}
              defaultKey="name"
            >
              Team
            </SortableHeader>
            <TableHead>
              <span className="inline-flex items-center gap-1">
                LiteLLM
                <FieldHelp field="LiteLLM">
                  Whether this person is connected to a LiteLLM user. Their
                  LiteLLM spend and budget show only when they are.
                </FieldHelp>
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const name = row.displayName ?? row.email ?? row.oid;
            const state = linkStateOf(row);
            return (
              <TableRow
                key={row.oid}
                className="cursor-pointer"
                onClick={(event) => {
                  const target = event.target;
                  // Design System — Users, round 3, T-UP4: portaled dialogs bubble through the row.
                  if (
                    !(target instanceof Node) ||
                    !event.currentTarget.contains(target)
                  ) {
                    return;
                  }
                  if (
                    target instanceof Element &&
                    target.closest("a,button,input,[role=menuitem]")
                  ) {
                    return;
                  }
                  router.push(
                    `/dashboard/manage/users/${encodeURIComponent(row.oid)}`,
                  );
                }}
              >
                <TableCell className="font-medium">
                  <Link
                    href={`/dashboard/manage/users/${encodeURIComponent(row.oid)}`}
                    className="underline-offset-2 hover:underline"
                  >
                    {name}
                  </Link>
                </TableCell>
                <TableCell>
                  <div
                    className="block max-w-[24ch] truncate"
                    title={row.email ?? undefined}
                  >
                    {row.email ?? EMPTY}
                  </div>
                </TableCell>
                <TableCell>{METHOD_LABELS[row.authMethod]}</TableCell>
                <TableCell>{day(row.createdAt)}</TableCell>
                <TableCell>
                  {day(row.lastSignInAt, "Not signed in yet")}
                </TableCell>
                <TableCell>
                  <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
                    <span>
                      {row.memberTeamId
                        ? (teamNames.get(row.memberTeamId) ?? row.memberTeamId)
                        : EMPTY}
                    </span>
                    {steps.team && !row.memberTeamId ? (
                      <PersonPlacement
                        oid={row.oid}
                        name={name}
                        state={row.state}
                        invites={row.invites}
                        onDone={refresh}
                      />
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
                    {state &&
                    (litellmConfigured || state.state === "linked") ? (
                      <LiteLLMLinkCell
                        subject={{
                          oid: row.oid,
                          name,
                          email: row.email,
                          version: row.linkVersion,
                        }}
                        link={state}
                        canWrite={steps.link && row.oid !== ownOid}
                        canCreate={canCreate}
                        onChanged={refresh}
                        compact
                      />
                    ) : (
                      <Badge variant="outline">
                        {litellmConfigured
                          ? "Not linked"
                          : "LiteLLM not configured"}
                      </Badge>
                    )}
                    {canResetSpend &&
                    litellmConfigured &&
                    row.litellm.state === "linked" ? (
                      <ResetMemberSpendDialog
                        oid={row.oid}
                        litellmUserId={row.litellm.litellmUserId}
                        name={name}
                        compact
                      />
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {truncated ? (
        <p className="text-muted-foreground text-sm">
          The list is truncated at 2,000 people; search to find anyone else.
        </p>
      ) : null}
      {directory.hasNextPage && !term ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={directory.isFetchingNextPage}
            onClick={() => void directory.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      ) : null}
    </div>
  );
}

type PanelProps = {
  steps: AddUserSteps;
  ownOid: string;
  authMethod: AccessViewer["authMethod"];
  stepUp: StepUpActions;
  litellmConfigured: boolean;
  canResetSpend: boolean;
  canSync?: boolean;
  recentAuth?: boolean;
};

function PeoplePanel({
  canCreate,
  litellmConfigured,
  canResetSpend,
  canSync = false,
  steps,
  ownOid,
  authMethod,
  stepUp,
  recentAuth = true,
}: PanelProps & { canCreate: boolean }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [term, setTerm] = useState<string | undefined>(undefined);
  useEffect(() => {
    const trimmed = text.trim();
    const next = trimmed.length >= MIN_TERM ? trimmed : undefined;
    const timer = setTimeout(() => setTerm(next), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const canAdd = steps.password || steps.team;
  // T-UP13: the step-up returns here with ?add=user; the flag is read once and
  // removed with a history replace. A caller with no Add user step gets no dialog.
  const [addFlag, setAddFlag] = useQueryState(
    "add",
    parseAsString.withOptions({ history: "replace" }),
  );
  const [flagRead, setFlagRead] = useState(false);
  if (addFlag !== null && !flagRead) {
    setFlagRead(true);
    if (addFlag === "user" && canAdd) setAdding(true);
  } else if (addFlag === null && flagRead) {
    setFlagRead(false);
  }
  useEffect(() => {
    if (addFlag !== null) void setAddFlag(null);
  }, [addFlag, setAddFlag]);
  return (
    <Panel
      title="People"
      boundaryTitle="the people list"
      description="People who have signed in or been added, with their team and LiteLLM link."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-40 min-w-0 sm:w-56">
            <Search
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2"
            />
            <Input
              type="search"
              aria-label="Search people"
              placeholder="Search people"
              maxLength={100}
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="pl-8"
            />
          </div>
          {canSync ? (
            <div className="flex items-center gap-1">
              <LiteLLMSyncButton />
              <FieldHelp field="Sync from LiteLLM">
                Reads the users LiteLLM has and links or lists them here. It
                writes nothing to LiteLLM.
              </FieldHelp>
            </div>
          ) : null}
          {canAdd ? (
            <Button type="button" size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Add user
            </Button>
          ) : null}
        </div>
      }
    >
      <People
        steps={steps}
        ownOid={ownOid}
        canCreate={canCreate}
        litellmConfigured={litellmConfigured}
        canResetSpend={canResetSpend}
        term={term}
      />
      {adding ? (
        <AddUserDialog
          steps={steps}
          authMethod={authMethod}
          stepUp={stepUp}
          recentAuth={recentAuth}
          onClose={() => setAdding(false)}
          onWritten={() => {
            void queryClient.invalidateQueries({
              queryKey: queryKeys.manageUsers.all,
            });
            void queryClient.invalidateQueries({
              queryKey: queryKeys.access.all,
            });
          }}
        />
      ) : null}
    </Panel>
  );
}

function DerivedPeoplePanel(props: PanelProps) {
  return <PeoplePanel {...props} canCreate={useCanCreate()} />;
}

// The page resolves canCreate and litellmConfigured on the server (LiteLLM
// spec LD37: not configured is a handled state), so no extra request is made.
export function UsersPeoplePanel({
  canCreate,
  litellmConfigured = true,
  canResetSpend = false,
  canSync = false,
  ...rest
}: Omit<PanelProps, "litellmConfigured" | "canResetSpend" | "canSync"> & {
  // Absent: derived from the list route's enabledOperations (edition and toggle).
  canCreate?: boolean;
  litellmConfigured?: boolean;
  // RS1: resolved by the page (configured, toggle on, caller may write).
  canResetSpend?: boolean;
  // SYNC1: resolved by the page; the route decides the write again.
  canSync?: boolean;
}) {
  const props = { ...rest, litellmConfigured, canResetSpend, canSync };
  return canCreate === undefined ? (
    <DerivedPeoplePanel {...props} />
  ) : (
    <PeoplePanel {...props} canCreate={litellmConfigured && canCreate} />
  );
}
