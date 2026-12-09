"use client";

import { MemberRowSchema } from "@llm-usage-lens/shared";
import type { MemberRow, OrgUnits, PendingItem } from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";

import { FieldHelp } from "@/components/display/FieldHelp";
import { EmptyState } from "@/components/display/EmptyState";
import { accessErrorMessage } from "@/components/settings/access/access-error-message";
import {
  fetchAllPages,
  idPath,
  rowName,
  useOrgUnits,
} from "@/components/settings/access/access-queries";
import { IgnoredSchema } from "@/components/settings/access/access-schemas";
import { AcceptInviteDialog } from "@/components/settings/access/AcceptInviteDialog";
import {
  accessCapabilities,
  canAcceptInvite,
} from "@/components/settings/access/capabilities";
import { ConfirmDialog } from "@/components/settings/access/ConfirmDialog";
import {
  FormError,
  FormField,
  FormStatus,
  NativeSelect,
} from "@/components/settings/access/form-controls";
import {
  staleKeys,
  usePendingInvites,
  useStaleInvites,
} from "@/components/settings/access/invite-queries";
import type { AccessViewer } from "@/components/settings/access/types";
import { Badge } from "@/components/ui/badge";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { mutateApi } from "@/lib/query/fetch-api";
import { sectionData } from "@/lib/query/section-data";
import { formatSydneyDate } from "@/lib/sydney-time";
import { queryKeys } from "@/lib/query/keys";

// Source: docs/specs/2026-11-10-access-control.md - "Membership, admin scopes
// and lifecycle" (one team per member; Joiner: a work email becomes a pending
// item bound at first sign-in; Mover: atomic move), "Permission matrix",
// "Identity, SSO mapping and defaults" (SSO rows are read-only), "API routes
// (additions)". The write routes enforce the matrix again (Rule 10.3).
const EmailSchema = z.email("Enter a valid email address");

type MemberInvite = PendingItem & { kind: "affiliation" };

type Dialogs =
  | { kind: "remove"; member: MemberRow }
  | { kind: "move"; member: MemberRow }
  | { kind: "approve"; invite: MemberInvite }
  | { kind: "cancel"; invite: MemberInvite }
  | null;

function MoveDialog({
  member,
  teams,
  pending,
  error,
  onMove,
  onClose,
}: {
  member: MemberRow;
  teams: OrgUnits["teams"];
  pending: boolean;
  error: string | null;
  onMove: (toTeamId: string) => void;
  onClose: () => void;
}) {
  const options = teams.filter((t) => t.id !== member.teamId);
  const [chosen, setChosen] = useState<string | null>(null);
  const destination = chosen ?? options[0]?.id ?? "";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move member</DialogTitle>
          <DialogDescription>
            Moves the member to another team in one step.
          </DialogDescription>
        </DialogHeader>
        <FormField label="Destination team">
          {(props) => (
            <NativeSelect
              {...props}
              value={destination}
              onChange={(e) => setChosen(e.target.value)}
            >
              {options.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {error ? <FormError>{error}</FormError> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || destination === ""}
            onClick={() => onMove(destination)}
          >
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MembersSection({
  viewer,
  teamId: routeTeamId,
  part = "all",
}: {
  viewer: AccessViewer;
  // Unit TM1 (D-TM2): the team page passes its team; the section then renders
  // no chooser and ignores ?team=.
  teamId?: string;
  // Unit TM2 (Design System - Team page, round 4): the Team page shows the
  // list alone, the Edit page's Add member panel the form alone.
  part?: "all" | "list" | "form";
}) {
  const capabilities = accessCapabilities(viewer);
  const queryClient = useQueryClient();
  const router = useRouter();
  const teams = sectionData(useOrgUnits())?.teams;
  // On the Team page the page's picker owns ?team=; this section follows it
  // (Design System - Management pages, Team page views and links). A pick here
  // stays local until the page's team changes again.
  const [pageTeam] = useQueryState("team", parseAsString);
  const [chosen, setChosen] = useState<string | null>(null);
  const [seenPageTeam, setSeenPageTeam] = useState(pageTeam);
  if (seenPageTeam !== pageTeam) {
    setSeenPageTeam(pageTeam);
    setChosen(null);
  }
  const known = (id: string | null) =>
    id !== null && teams?.some((t) => t.id === id) ? id : null;
  const teamId =
    routeTeamId ?? known(chosen) ?? known(pageTeam) ?? teams?.[0]?.id;
  const membersQuery = useQuery({
    queryKey: queryKeys.access.members(teamId),
    queryFn: () =>
      fetchAllPages(
        `/api/teams/${idPath(teamId ?? "")}/members`,
        MemberRowSchema,
      ),
    enabled: teamId !== undefined,
  });
  const members = sectionData(membersQuery);
  // Unit TM2 (Access Control - "Invites in the member list"): the team's
  // pending member invites join the list. A failing read leaves the members.
  const invitesQuery = usePendingInvites(teamId, teamId !== undefined);
  const staleQuery = useStaleInvites(teamId, teamId !== undefined);
  const invites = (invitesQuery.data ?? []).filter(
    (i): i is MemberInvite => i.kind === "affiliation" && i.teamId === teamId,
  );
  const stale = staleKeys(
    staleQuery.data,
    (r) => r.kind === "affiliation" && r.teamId === teamId,
  );

  const [dialog, setDialog] = useState<Dialogs>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);

  // D-R4-5: a write re-reads every access list (members, invites, admins,
  // visibility); the page's server data (the Summary) refreshes where it changed.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.access.all });

  const add = useMutation({
    mutationFn: (emailOrUpn: string) =>
      mutateApi(
        `/api/teams/${idPath(teamId ?? "")}/members`,
        "POST",
        { emailOrUpn },
        IgnoredSchema,
      ),
    onSuccess: (_data, emailOrUpn) => {
      setEmail("");
      setNotice(
        `${emailOrUpn} is pending and is added to the team at their first sign-in.`,
      );
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (member: MemberRow) =>
      mutateApi(
        `/api/teams/${idPath(member.teamId)}/members/${idPath(member.oid)}`,
        "DELETE",
        { version: member.version },
        IgnoredSchema,
      ),
    onSuccess: () => {
      setDialog(null);
      void refresh();
      router.refresh();
    },
    onError: () => void refresh(),
  });
  const cancelInvite = useMutation({
    mutationFn: (invite: MemberInvite) =>
      mutateApi(
        `/api/teams/${idPath(invite.teamId)}/members/${idPath(invite.emailOrUpn)}`,
        "DELETE",
        { version: invite.version },
        IgnoredSchema,
      ),
    onSuccess: () => {
      setDialog(null);
      void refresh();
    },
    onError: () => void refresh(),
  });
  const move = useMutation({
    mutationFn: (input: { member: MemberRow; toTeamId: string }) =>
      mutateApi(
        `/api/affiliations/${idPath(input.member.oid)}/move`,
        "POST",
        {
          fromTeamId: input.member.teamId,
          toTeamId: input.toTeamId,
          version: input.member.version,
        },
        IgnoredSchema,
      ),
    onSuccess: () => {
      setDialog(null);
      void refresh();
      router.refresh();
    },
    onError: () => void refresh(),
  });

  if (members === undefined || teams === undefined || invitesQuery.isPending) {
    if (teams !== undefined && teamId === undefined) {
      return <EmptyState title="No teams to manage." />;
    }
    return <Skeleton className="h-48 w-full" />;
  }
  if (teamId === undefined) return <EmptyState title="No teams to manage." />;

  function submit(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    add.reset();
    const parsed = EmailSchema.safeParse(email.trim());
    if (!parsed.success) {
      setEmailError(parsed.error.issues[0]?.message);
      return;
    }
    setEmailError(undefined);
    add.mutate(parsed.data);
  }

  function open(next: Dialogs) {
    remove.reset();
    move.reset();
    cancelInvite.reset();
    setDialog(next);
  }

  return (
    <div className="flex flex-col gap-4">
      {routeTeamId === undefined ? (
        <div className="max-w-[72ch]">
          <FormField label="Team">
            {(props) => (
              <NativeSelect
                {...props}
                value={teamId}
                onChange={(e) => {
                  setChosen(e.target.value);
                  setNotice(null);
                  add.reset();
                }}
              >
                {(teams ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
      ) : null}

      {part === "form" ? null : members.length === 0 && invites.length === 0 ? (
        <EmptyState title="No members in this team yet." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const name = rowName(member);
              const email = member.email;
              return (
                <TableRow key={member.oid}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span>{name}</span>
                      {email && email !== name ? (
                        <span className="text-muted-foreground text-xs">
                          {email}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {member.source === "sso" ? (
                      <Badge variant="outline">Managed in Entra</Badge>
                    ) : (
                      <Badge variant="outline">Added here</Badge>
                    )}
                    {member.signedIn ? null : (
                      <span className="text-muted-foreground ml-2 text-xs">
                        Not signed in yet
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {member.source === "ui" ? (
                      <div className="flex items-center gap-1">
                        {capabilities.moveMember ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Move ${name}`}
                            onClick={() => open({ kind: "move", member })}
                          >
                            <ArrowRightLeft aria-hidden />
                          </Button>
                        ) : null}
                        {capabilities.members ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove ${name}`}
                            onClick={() => open({ kind: "remove", member })}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
            {invites.map((invite) => {
              const team = teams.find((t) => t.id === invite.teamId);
              const may =
                capabilities.members &&
                team !== undefined &&
                canAcceptInvite(viewer, {
                  id: team.id,
                  departmentId: team.departmentId,
                });
              return (
                <TableRow key={`invite:${invite.emailOrUpn}`}>
                  <TableCell>{invite.emailOrUpn}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">
                        Invited — not a member yet
                      </Badge>
                      {stale.has(invite.emailOrUpn.toLowerCase()) ? (
                        <Badge variant="outline">Stale</Badge>
                      ) : null}
                      <span className="text-muted-foreground font-mono text-xs">
                        {formatSydneyDate(invite.createdAt)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    {may ? (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`Approve ${invite.emailOrUpn}`}
                          onClick={() => {
                            setDialog({ kind: "approve", invite });
                          }}
                        >
                          Approve
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Cancel invite ${invite.emailOrUpn}`}
                          onClick={() => open({ kind: "cancel", invite })}
                        >
                          Cancel invite
                        </Button>
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {part === "list" || !capabilities.members ? null : (
        <form
          onSubmit={submit}
          noValidate
          className="flex max-w-[72ch] flex-col gap-3"
        >
          <FormField
            label="Work email or UPN"
            error={emailError}
            help={
              <FieldHelp field="Work email or UPN (new member)">
                The address the person signs in with. If they have not signed in
                yet, they get an invitation that binds when they do.
              </FieldHelp>
            }
          >
            {(props) => (
              <Input
                {...props}
                type="text"
                inputMode="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </FormField>
          <div>
            <Button type="submit" size="sm" disabled={add.isPending}>
              Add member
            </Button>
          </div>
          {add.isError ? (
            <FormError>{accessErrorMessage(add.error)}</FormError>
          ) : null}
          {notice ? <FormStatus>{notice}</FormStatus> : null}
        </form>
      )}

      {dialog?.kind === "remove" ? (
        <ConfirmDialog
          title="Remove member"
          description={`Remove ${rowName(dialog.member)} from this team?`}
          confirmLabel="Remove"
          pending={remove.isPending}
          error={remove.isError ? accessErrorMessage(remove.error) : null}
          onConfirm={() => remove.mutate(dialog.member)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "approve" ? (
        <AcceptInviteDialog
          teamId={dialog.invite.teamId}
          teamName={
            teams.find((t) => t.id === dialog.invite.teamId)?.name ??
            dialog.invite.teamId
          }
          inviteKey={dialog.invite.emailOrUpn}
          onClose={() => setDialog(null)}
          onAccepted={() => {
            setDialog(null);
            router.refresh();
          }}
        />
      ) : null}
      {dialog?.kind === "cancel" ? (
        <ConfirmDialog
          title="Cancel invite"
          description={`Cancel the invite for ${dialog.invite.emailOrUpn}? They will not join this team at their first sign-in.`}
          confirmLabel="Cancel invite"
          pending={cancelInvite.isPending}
          error={
            cancelInvite.isError ? accessErrorMessage(cancelInvite.error) : null
          }
          onConfirm={() => cancelInvite.mutate(dialog.invite)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "move" ? (
        <MoveDialog
          member={dialog.member}
          teams={teams ?? []}
          pending={move.isPending}
          error={move.isError ? accessErrorMessage(move.error) : null}
          onMove={(toTeamId) =>
            move.mutate({ member: dialog.member, toTeamId })
          }
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
