"use client";

import { InviteCandidateSchema } from "@llm-usage-lens/shared";
import type { InviteCandidate } from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { accessErrorMessage } from "@/components/settings/access/access-error-message";
import { idPath } from "@/components/settings/access/access-queries";
import {
  IgnoredSchema,
  pageOf,
} from "@/components/settings/access/access-schemas";
import { FormError } from "@/components/settings/access/form-controls";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchApi, mutateApi } from "@/lib/query/fetch-api";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite"
// (units INV1 and TM2: server-computed candidates for every role, never typed
// or searched; one candidate is confirmed, none is explained, several are a
// choice; the body is { oid } only), Design System - "Team page, round 4". The
// route enforces the matrix and every refusal again.
const differs = (value: string | null, key: string) =>
  value === null || value.toLowerCase() !== key.toLowerCase();

const nameOf = (c: InviteCandidate) =>
  c.displayName ?? c.email ?? c.upn ?? c.oid;

function CandidateOption({
  candidate,
  inviteKey,
  checked,
  onChoose,
}: {
  candidate: InviteCandidate;
  inviteKey: string;
  checked: boolean;
  onChoose: () => void;
}) {
  return (
    <label className="border-border flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm">
      <input
        type="radio"
        name="invite-candidate"
        className="mt-1"
        checked={checked}
        onChange={onChoose}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{nameOf(candidate)}</span>
        <span className="text-muted-foreground break-all">
          UPN: {candidate.upn ?? "—"}
          {differs(candidate.upn, inviteKey) ? (
            <span className="text-destructive ml-2 text-xs">UPN differs</span>
          ) : null}
        </span>
        <span className="text-muted-foreground break-all">
          Email: {candidate.email ?? "—"}
          {differs(candidate.email, inviteKey) ? (
            <span className="text-destructive ml-2 text-xs">email differs</span>
          ) : null}
        </span>
      </span>
    </label>
  );
}

export function AcceptInviteDialog({
  teamId,
  teamName,
  inviteKey,
  onClose,
  onAccepted,
}: {
  teamId: string;
  teamName: string;
  inviteKey: string;
  onClose: () => void;
  onAccepted: (oid: string) => void;
}) {
  const queryClient = useQueryClient();
  const [pickedOid, setPickedOid] = useState<string | null>(null);

  const base = `/api/teams/${idPath(teamId)}/members/pending/${idPath(inviteKey)}`;
  const candidatesQuery = useQuery({
    queryKey: ["access", "invite-candidates", teamId, inviteKey],
    queryFn: () =>
      fetchApi(`${base}/candidates`, pageOf(InviteCandidateSchema)),
    retry: false,
  });
  const candidates = candidatesQuery.data?.items;
  // Several candidates: preselect only when exactly one is exact; an email-only
  // match is shown, never selected (Access Control - Placing a person by hand,
  // T-IV2). A single candidate is the one confirmed.
  const exactOnes = candidates?.filter((c) => c.exact) ?? [];
  const preselectedOid = exactOnes.length === 1 ? exactOnes[0]?.oid : undefined;
  const chosenOid =
    candidates?.length === 1
      ? candidates[0]?.oid
      : (pickedOid ?? preselectedOid ?? null);
  const chosen = candidates?.find((c) => c.oid === chosenOid) ?? null;

  const accept = useMutation({
    mutationFn: (oid: string) =>
      mutateApi(`${base}/accept`, "POST", { oid }, IgnoredSchema),
    onSuccess: (_data, oid) => {
      void queryClient.invalidateQueries({ queryKey: ["access"] });
      onAccepted(oid);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: ["access"] }),
  });

  const none = candidates !== undefined && candidates.length === 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve {inviteKey}</DialogTitle>
          <DialogDescription>
            {none
              ? "This person has not signed in yet. They join at their first SSO sign-in."
              : `Confirm who ${inviteKey} is, so they join ${teamName} now.`}
          </DialogDescription>
        </DialogHeader>
        {candidates === undefined ? (
          candidatesQuery.isError ? (
            <FormError>{accessErrorMessage(candidatesQuery.error)}</FormError>
          ) : (
            <Skeleton className="h-24 w-full" />
          )
        ) : candidates.length === 1 && chosen ? (
          <p className="text-sm">
            Approve {nameOf(chosen)}
            {(chosen.email ?? chosen.upn)
              ? ` (${chosen.email ?? chosen.upn})`
              : ""}
            ? They join {teamName} now.
          </p>
        ) : candidates.length > 1 ? (
          <div
            role="radiogroup"
            aria-label="Candidates"
            className="flex flex-col gap-2"
          >
            {candidates.map((candidate) => (
              <CandidateOption
                key={candidate.oid}
                candidate={candidate}
                inviteKey={inviteKey}
                checked={candidate.oid === chosen?.oid}
                onChoose={() => setPickedOid(candidate.oid)}
              />
            ))}
          </div>
        ) : null}
        {accept.isError ? (
          <FormError>{accessErrorMessage(accept.error)}</FormError>
        ) : null}
        <DialogFooter>
          {candidates === undefined || none ? (
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={chosen === null || accept.isPending}
                onClick={() => {
                  if (chosen) {
                    accept.reset();
                    accept.mutate(chosen.oid);
                  }
                }}
              >
                Approve
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
