"use client";

import { LiteLLMProxyTeamMembersResponseSchema } from "@llm-usage-lens/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Wallet } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import { formatUsd } from "@/components/charts/chart-data";
import { EmptyState } from "@/components/display/EmptyState";
import {
  ActionGroup,
  ConfirmDialog,
  useFocusReturn,
  IconButton,
} from "@/components/litellm/team/icon-actions";
import { PanelSkeleton } from "@/components/settings/litellm-panel/PanelSkeleton";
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
import {
  ApiRequestError,
  fetchApi,
  mutateApi,
  withRefreshRound,
} from "@/lib/query/fetch-api";
import { sectionData } from "@/lib/query/section-data";
import { queryKeys } from "@/lib/query/keys";

// Source: LiteLLM spec - API routes (GET /api/litellm/proxy-teams/[id]/members,
// the two member POST routes, RS2 D-RS4, D-RS6); Design System - "Reset any
// LiteLLM user" (D-RS7). A LiteLLM team's members by LiteLLM id, each with
// Reset spend and Reset budget when the caller may write and the operation is on.
const WriteDataSchema = z.record(z.string(), z.unknown());

export function LiteLLMTeamMembersPanel({
  litellmTeamId,
  teamName,
  canReset,
}: {
  litellmTeamId: string;
  teamName: string;
  canReset: boolean;
}) {
  const queryClient = useQueryClient();
  const base = `/api/litellm/proxy-teams/${encodeURIComponent(litellmTeamId)}/members`;
  const query = useQuery({
    queryKey: queryKeys.litellm.proxyTeamMembers(litellmTeamId),
    queryFn: () => fetchApi(base, LiteLLMProxyTeamMembersResponseSchema),
  });
  const isMobile = useIsMobile();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One dialog per panel, so switching table/cards keeps it open (RV-D7).
  const focus = useFocusReturn();
  const [openReset, setOpenReset] = useState<{
    kind: "reset-spend" | "reset-budget";
    userId: string;
  } | null>(null);

  // The read's error reaches the section boundary (Rule 40.4, 60.17).
  const data = sectionData(query);
  if (data === undefined) return <PanelSkeleton />;
  const { items, enabledOperations } = data;
  const ops = new Set(enabledOperations);
  const truncated = "truncated" in data && data.truncated === true;
  if (items.length === 0) {
    return <EmptyState size="sm" title={`No members in ${teamName}.`} />;
  }

  async function reset(userId: string, action: string) {
    setPending(true);
    setError(null);
    try {
      await mutateApi(
        `${base}/${encodeURIComponent(userId)}/${action}`,
        "POST",
        undefined,
        WriteDataSchema,
      );
      await withRefreshRound(() =>
        queryClient.invalidateQueries({
          queryKey: queryKeys.litellm.proxyTeamMembers(litellmTeamId),
        }),
      );
    } catch (caught) {
      if (!(caught instanceof ApiRequestError)) throw caught;
      setError(caught.message);
    } finally {
      setPending(false);
    }
  }

  const actions = (item: (typeof items)[number]) => {
    const label = item.person?.name ?? item.email;
    return (
      <ActionGroup>
        {ops.has("resetMemberSpend") ? (
          <IconButton
            label={`Reset spend for ${label}`}
            text="Reset spend"
            icon={RotateCcw}
            disabled={pending}
            onClick={(event) => {
              focus.remember(event.currentTarget);
              setOpenReset({ kind: "reset-spend", userId: item.userId });
            }}
          />
        ) : null}
        {ops.has("resetMemberBudget") ? (
          <IconButton
            label={`Reset budget for ${label}`}
            text="Reset budget"
            icon={Wallet}
            disabled={pending}
            onClick={(event) => {
              focus.remember(event.currentTarget);
              setOpenReset({ kind: "reset-budget", userId: item.userId });
            }}
          />
        ) : null}
      </ActionGroup>
    );
  };
  const resetItem = openReset
    ? items.find((item) => item.userId === openReset.userId)
    : undefined;
  const resetLabel = resetItem
    ? (resetItem.person?.name ?? resetItem.email)
    : "";
  const spendText = (item: (typeof items)[number]) =>
    item.spend === undefined ? "-" : formatUsd(item.spend);
  const budgetText = (item: (typeof items)[number]) =>
    item.spend === undefined
      ? "-"
      : item.maxBudget == null
        ? "No budget"
        : formatUsd(item.maxBudget);

  return (
    <div className="flex flex-col gap-2">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {truncated ? (
        <p className="text-muted-foreground text-sm">
          Only the first 200 members are listed.
        </p>
      ) : null}
      {openReset && resetItem ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => {
            if (!next) setOpenReset(null);
          }}
          title={
            openReset.kind === "reset-spend"
              ? `Reset spend for ${resetLabel}?`
              : `Reset budget for ${resetLabel}?`
          }
          description={
            openReset.kind === "reset-spend"
              ? `Sets ${resetLabel}'s spend to $0.00 in ${teamName}. Usage history, cost data and the audit log do not change. Recorded in the audit log.`
              : "The member's budget period restarts."
          }
          onConfirm={() => void reset(openReset.userId, openReset.kind)}
          onCloseAutoFocus={focus.onCloseAutoFocus}
        />
      ) : null}
      {isMobile ? (
        <ul
          role="list"
          aria-label={`Members of ${teamName}`}
          className="space-y-3"
        >
          {items.map((item) => (
            <li
              key={item.userId}
              className="bg-card text-card-foreground rounded-card space-y-3 border p-4"
            >
              <div className="min-w-0 font-medium break-all">{item.email}</div>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm min-[480px]:grid-cols-2">
                <div className="col-span-2 min-w-0">
                  <dt className="text-muted-foreground text-xs">
                    Dashboard user
                  </dt>
                  <dd className="break-words">
                    {item.person?.name ?? "Not linked"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Spend</dt>
                  <dd className="font-mono tabular-nums">{spendText(item)}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground text-xs">Budget</dt>
                  <dd className="font-mono tabular-nums">{budgetText(item)}</dd>
                </div>
              </dl>
              {canReset ? (
                <div className="overflow-x-auto py-1">{actions(item)}</div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Table>
          <TableCaption className="sr-only">{`Members of ${teamName}`}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Dashboard user</TableHead>
              <TableHead className="text-right">Spend</TableHead>
              <TableHead className="text-right">Budget</TableHead>
              {canReset ? <TableHead>Actions</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              return (
                <TableRow key={item.userId}>
                  <TableCell>
                    <span
                      className="block max-w-[28ch] truncate"
                      title={item.email}
                    >
                      {item.email}
                    </span>
                  </TableCell>
                  <TableCell>{item.person?.name ?? "Not linked"}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {item.spend === undefined ? "-" : formatUsd(item.spend)}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {item.spend === undefined
                      ? "-"
                      : item.maxBudget == null
                        ? "No budget"
                        : formatUsd(item.maxBudget)}
                  </TableCell>
                  {canReset ? <TableCell>{actions(item)}</TableCell> : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
