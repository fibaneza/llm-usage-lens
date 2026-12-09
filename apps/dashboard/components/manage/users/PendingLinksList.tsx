"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import {
  PendingLinkRemovedSchema,
  PendingLinksPageSchema,
} from "@llm-usage-lens/shared";

import { EmptyState } from "@/components/display/EmptyState";
import { Panel } from "@/components/display/Panel";
import { AddUserDialog } from "@/components/manage/users/AddUserDialog";
import { SearchInput } from "@/components/table/SearchInput";
import { TeamPickerDialog } from "@/components/manage/users/TeamPickerDialog";
import type {
  AccessViewer,
  StepUpActions,
} from "@/components/settings/access/types";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { AddUserSteps } from "@/lib/auth/add-user-steps";
import { ApiRequestError, fetchApi, mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Source: Design System - "Sync from LiteLLM", Not signed in yet (people known
// only from LiteLLM, read from GET /api/identities/pending-links; admin and
// org-admin can Remove one); Access Control - API routes (additions): 25 rows
// a page with an opaque cursor, DELETE { email, version }. Unit INV2 (Design
// System - Users, "Not signed in yet"; Access Control - SM6, SM8): with SSO the
// row offers Invite; without SSO also Add user (email filled in, internal-admin)
// and the hint "Joins at first SSO sign-in". The page passes the sign-in mode
// as a flag; this component never reads the Entra variable (T-SM5). The row schema names only
// what is shown, so an SSO reference in a payload is dropped on parse (S20);
// the route's own shape is the shared contract (agent decision, 2026-11-24).
const PATH = "/api/identities/pending-links";

type Item = z.infer<typeof PendingLinksPageSchema>["items"][number];

// Only the API's own error answer is shown; a parse or network failure would
// print schema internals (field names) on screen (Rule 50.6, S20).
const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof ApiRequestError ? cause.message : fallback;

type Placing =
  | { kind: "invite"; email: string }
  | { kind: "add-user"; email: string }
  | null;

// A failed read reaches the Panel's boundary by throwing (Rule 60.17); only
// the remove error, a write, stays inline.
function ReadGate({ error }: { error: unknown }) {
  if (error) throw error;
  return null;
}

export function PendingLinksList({
  canRemove,
  steps,
  sso = true,
  authMethod,
  stepUp,
  recentAuth = true,
}: {
  canRemove: boolean;
  steps?: AddUserSteps;
  sso?: boolean;
  authMethod?: AccessViewer["authMethod"];
  stepUp?: StepUpActions;
  recentAuth?: boolean;
}) {
  const [placing, setPlacing] = useState<Placing>(null);
  const [q, setQ] = useState("");
  const term = q.trim().length >= 2 ? q.trim() : undefined;
  const queryClient = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: queryKeys.manageUsers.pendingFor(term ?? ""),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (pageParam) params.set("cursor", pageParam);
      if (term) params.set("q", term);
      const query = params.toString();
      return fetchApi(
        query ? `${PATH}?${query}` : PATH,
        PendingLinksPageSchema,
      );
    },
    getNextPageParam: (page) => page.cursor,
  });
  const [removeError, setRemoveError] = useState<string | null>(null);
  const items: Item[] = list.data?.pages.flatMap((page) => page.items) ?? [];
  const cursor = list.hasNextPage;
  // While a Retry runs the cached error is not shown again (T-P5S2).
  // The error is shown only if it is newer than the last Retry click, because
  // the observer reports the retried read a tick late.
  const [clearedAt, setClearedAt] = useState(0);
  const failed = list.isError && list.errorUpdatedAt > clearedAt;
  const loading = list.isPending || (list.isError && !failed);
  const error = removeError;
  const load = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.manageUsers.pending,
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.manageUsers.directory,
      }),
    ]);

  async function remove(item: Item) {
    try {
      await mutateApi(
        PATH,
        "DELETE",
        item.email
          ? { email: item.email, version: item.version }
          : { litellmUserId: item.litellmUserId, version: item.version },
        PendingLinkRemovedSchema,
      );
      setRemoveError(null);
      await load();
    } catch (cause) {
      setRemoveError(messageOf(cause, "Could not remove."));
    }
  }

  return (
    <Panel
      title="Not signed in yet"
      boundaryTitle="the people not signed in yet"
      description="People known only from LiteLLM. They are linked when they sign in."
      onReset={() => {
        setClearedAt(Date.now());
        void list.refetch();
      }}
    >
      <ReadGate error={failed ? list.error : null} />
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <SearchInput
        value={q}
        onChange={setQ}
        label="Search not signed in yet"
        hideLabel
        placeholder="Search by email or LiteLLM id"
        delayMs={500}
        maxLength={100}
      />
      {loading ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          title={term ? "No one matches." : "Nobody is waiting to sign in."}
        />
      ) : (
        <ul className="text-cell flex flex-col gap-1">
          {items.map((item) => (
            <li
              key={item.litellmUserId}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="flex max-w-full min-w-0 flex-wrap gap-x-3">
                {item.email ? (
                  <span className="break-all">{item.email}</span>
                ) : null}
                <span className="text-muted-foreground font-mono break-all">
                  {item.litellmUserId}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {item.email && steps?.team ? (
                  <span className="flex flex-col items-start gap-0.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Invite ${item.email}`}
                      onClick={() =>
                        item.email &&
                        setPlacing({ kind: "invite", email: item.email })
                      }
                    >
                      Invite
                    </Button>
                    {sso ? null : (
                      <span className="text-muted-foreground text-xs">
                        Joins at first SSO sign-in
                      </span>
                    )}
                  </span>
                ) : null}
                {item.hasPasswordUser ? (
                  <span className="text-muted-foreground text-xs">
                    User added — setup pending
                  </span>
                ) : null}
                {item.email &&
                !item.hasPasswordUser &&
                !sso &&
                steps?.password &&
                authMethod &&
                stepUp ? (
                  <span className="flex flex-col items-start gap-0.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Add user ${item.email}`}
                      onClick={() =>
                        item.email &&
                        setPlacing({ kind: "add-user", email: item.email })
                      }
                    >
                      Add user
                    </Button>
                    <span className="text-muted-foreground text-xs">
                      Add them as a user to let them sign in
                    </span>
                  </span>
                ) : null}
                {canRemove ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Remove ${item.email ?? item.litellmUserId}`}
                    onClick={() => void remove(item)}
                  >
                    Remove
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {placing?.kind === "invite" ? (
        <TeamPickerDialog
          action={{ kind: "invite", email: placing.email }}
          personName={placing.email}
          onClose={() => setPlacing(null)}
          onDone={() => {
            setPlacing(null);
            void load();
            void queryClient.invalidateQueries({
              queryKey: queryKeys.access.all,
            });
          }}
        />
      ) : null}
      {placing?.kind === "add-user" && steps && authMethod && stepUp ? (
        <AddUserDialog
          steps={steps}
          authMethod={authMethod}
          stepUp={stepUp}
          recentAuth={recentAuth}
          initialEmail={placing.email}
          onClose={() => setPlacing(null)}
          onWritten={() => void load()}
        />
      ) : null}
      {cursor ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
    </Panel>
  );
}
