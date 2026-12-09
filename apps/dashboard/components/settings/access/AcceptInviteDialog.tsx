"use client";

import {
  InviteCandidateSchema,
  MemberAffiliationSchema,
} from "@llm-usage-lens/shared";
import type { InviteCandidate } from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { accessErrorMessage } from "@/components/settings/access/access-error-message";
import { idPath } from "@/components/settings/access/access-queries";
import { pageOf } from "@/components/settings/access/access-schemas";
import {
  FormError,
  FormField,
} from "@/components/settings/access/form-controls";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchApi, mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite"
// (units INV1 and TM2: server-computed candidates for every role, never typed
// or searched; one candidate is confirmed, none is explained, several are a
// choice; the body is { oid } only), Design System - "Team page, round 4". The
// route enforces the matrix and every refusal again. Unit AP1 (Approve without
// a sign-in, D-AP-4, T-AP-T1): with no candidate Approve sends
// { withoutSignIn: true, displayName? } and never an oid; the server decides
// whether anybody matches, and a 409 CONFLICT sends the dialog back to the
// candidates it now finds.
type AcceptBody =
  | { oid: string }
  | { withoutSignIn: true; displayName?: string };

const AcceptedSchema = MemberAffiliationSchema.pick({ oid: true });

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
        {candidate.signedIn === false ? (
          <span className="text-muted-foreground">Never signed in</span>
        ) : null}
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
  const [name, setName] = useState("");

  const base = `/api/teams/${idPath(teamId)}/members/pending/${idPath(inviteKey)}`;
  const candidatesQuery = useQuery({
    queryKey: queryKeys.access.inviteCandidates(teamId, inviteKey),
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
    mutationFn: (body: AcceptBody) =>
      mutateApi(`${base}/accept`, "POST", body, AcceptedSchema),
    // The member's id comes from the 201 answer on both paths: the chosen
    // candidate, or the person the server created (D-AP-6).
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.access.all });
      onAccepted(data.oid);
    },
    // Every refusal re-reads: a CONFLICT after Approve without a sign-in means
    // somebody now matches, and the candidates read shows who (D-AP-4).
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: queryKeys.access.all }),
  });

  const none = candidates !== undefined && candidates.length === 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={!none}>
        <DialogHeader>
          <DialogTitle>Approve {inviteKey}</DialogTitle>
          <DialogDescription>
            {none
              ? `${inviteKey} has not signed in yet. Approve to add them to ${teamName} now. Nothing more is needed from them; they can sign in later.`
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
            {chosen.signedIn === false ? (
              <span className="text-muted-foreground block">
                Never signed in
              </span>
            ) : null}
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
        ) : none ? (
          <FormField label="Name (optional)">
            {(props) => (
              <Input
                {...props}
                type="text"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </FormField>
        ) : null}
        {accept.isError ? (
          <FormError>{accessErrorMessage(accept.error)}</FormError>
        ) : null}
        <DialogFooter>
          {candidates === undefined ? (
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
                disabled={(!none && chosen === null) || accept.isPending}
                onClick={() => {
                  if (none) {
                    const displayName = name.trim();
                    accept.reset();
                    accept.mutate({
                      withoutSignIn: true,
                      ...(displayName ? { displayName } : {}),
                    });
                  } else if (chosen) {
                    accept.reset();
                    accept.mutate({ oid: chosen.oid });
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
