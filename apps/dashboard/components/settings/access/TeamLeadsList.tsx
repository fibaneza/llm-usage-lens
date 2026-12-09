"use client";

import {
  AdminScopeRowSchema,
  DirectoryPageSchema,
  MemberRowSchema,
} from "@llm-usage-lens/shared";
import type {
  AdminScopeRow,
  DirectoryRow,
  MemberRow,
  PendingItem,
} from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { EmptyState } from "@/components/display/EmptyState";
import { accessErrorMessage } from "@/components/settings/access/access-error-message";
import {
  fetchAllPages,
  idPath,
  rowName,
  useOrgUnits,
} from "@/components/settings/access/access-queries";
import { IgnoredSchema } from "@/components/settings/access/access-schemas";
import {
  accessCapabilities,
  canAcceptInvite,
} from "@/components/settings/access/capabilities";
import { ConfirmDialog } from "@/components/settings/access/ConfirmDialog";
import {
  FormError,
  FormField,
  FormStatus,
} from "@/components/settings/access/form-controls";
import {
  staleKeys,
  usePendingInvites,
  useStaleInvites,
} from "@/components/settings/access/invite-queries";
import type { AccessViewer } from "@/components/settings/access/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { fetchApi, mutateApi } from "@/lib/query/fetch-api";
import { sectionData } from "@/lib/query/section-data";
import { formatSydneyDate } from "@/lib/sydney-time";
import { queryKeys } from "@/lib/query/keys";

// Source: docs/specs/2026-11-10-access-control.md - "Team leads from the
// member list (unit TL1)" D-TL-1..D-TL-6; docs/specs/2026-05-15-design-system.md
// - "Team leads from the member list". One table of every member and every
// lead; one button per person; the routes decide who may write (D-TL-6).
const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 8;
const DEBOUNCE_MS = 250;

type AdminInvite = PendingItem & { kind: "adminScope" };

type Person = {
  oid: string;
  name: string;
  email: string | null;
  lead: AdminScopeRow | undefined;
  member: boolean;
  invite: AdminInvite | undefined;
};

const sameEmail = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

function mergePeople(
  members: readonly MemberRow[],
  admins: readonly AdminScopeRow[],
  invites: readonly AdminInvite[],
): { people: Person[]; unmatched: AdminInvite[] } {
  const byOid = new Map<string, Person>();
  for (const m of members) {
    byOid.set(m.oid, {
      oid: m.oid,
      name: rowName(m),
      email: m.email,
      lead: undefined,
      member: true,
      invite: undefined,
    });
  }
  for (const a of admins) {
    const known = byOid.get(a.oid);
    byOid.set(a.oid, {
      oid: a.oid,
      name: known?.name ?? rowName(a),
      email: known?.email ?? a.email,
      lead: a,
      member: known !== undefined,
      invite: undefined,
    });
  }
  // D-TL-7: an invitation for a person's email belongs on that person's row.
  const unmatched: AdminInvite[] = [];
  for (const invite of invites) {
    const person = [...byOid.values()].find(
      (p) => p.email !== null && sameEmail(p.email, invite.emailOrUpn),
    );
    if (person === undefined) unmatched.push(invite);
    else person.invite ??= invite;
  }
  const people = [...byOid.values()].sort(
    (a, b) =>
      Number(b.lead !== undefined) - Number(a.lead !== undefined) ||
      a.name.localeCompare(b.name),
  );
  return { people, unmatched };
}

function PersonCell({ name, email }: { name: string; email: string | null }) {
  return (
    <div className="flex min-w-0 flex-col break-words">
      <span>{name}</span>
      {email && email !== name ? (
        <span className="text-muted-foreground text-xs">{email}</span>
      ) : null}
    </div>
  );
}

function ActionButton({
  label,
  name,
  disabled,
  onClick,
}: {
  label: string;
  name: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={disabled ?? false}
      aria-label={`${label} ${name}`}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

export function TeamLeadsList({
  viewer,
  teamId,
}: {
  viewer: AccessViewer;
  teamId: string;
}) {
  const capabilities = accessCapabilities(viewer);
  const queryClient = useQueryClient();
  const router = useRouter();
  const orgUnits = sectionData(useOrgUnits());
  const team = orgUnits?.teams.find((t) => t.id === teamId);
  const teamName = team?.name ?? "this team";
  const path = `/api/teams/${idPath(teamId)}/admins`;

  const [notice, setNotice] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Person | null>(null);
  const [cancelling, setCancelling] = useState<AdminInvite | null>(null);
  const cancelInviteCall = (item: AdminInvite) =>
    mutateApi(
      `${path}/${idPath(item.emailOrUpn)}`,
      "DELETE",
      { version: item.version },
      IgnoredSchema,
    );
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const membersQuery = useQuery({
    queryKey: queryKeys.access.members(teamId),
    queryFn: () =>
      fetchAllPages(`/api/teams/${idPath(teamId)}/members`, MemberRowSchema),
  });
  const adminsQuery = useQuery({
    queryKey: queryKeys.access.admins(`team:${teamId}`),
    queryFn: () => fetchAllPages(path, AdminScopeRowSchema),
  });
  const members = sectionData(membersQuery);
  const admins = sectionData(adminsQuery);

  // Pending lead invitations that already exist stay listed (D-TL-5).
  const invitesQuery = usePendingInvites(undefined, true);
  const invites = (invitesQuery.data ?? []).filter(
    (i): i is AdminInvite =>
      i.kind === "adminScope" && i.scopeType === "team" && i.scopeId === teamId,
  );
  const staleQuery = useStaleInvites(undefined, true);
  const stale = staleKeys(
    staleQuery.data,
    (r) =>
      r.kind === "adminScope" && r.scopeType === "team" && r.scopeId === teamId,
  );
  const mayCancel =
    team !== undefined &&
    canAcceptInvite(viewer, { id: team.id, departmentId: team.departmentId });

  // D-TL-4: the directory search is for the two admin roles only (the roles
  // that may also grant department scopes); a lead makes no directory request.
  const canSearch = capabilities.grantDepartmentAdmin;
  const searching = canSearch && debounced.length >= MIN_QUERY_LENGTH;
  const directory = useQuery({
    queryKey: queryKeys.access.identityDirectory(debounced),
    queryFn: () =>
      fetchApi(
        `/api/identities/directory?q=${encodeURIComponent(debounced)}`,
        DirectoryPageSchema,
      ),
    enabled: searching,
  });

  // D-R4-5: a write re-reads every access list.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.access.all });

  const makeLead = useMutation({
    mutationFn: async (who: {
      oid: string;
      name: string;
      invite?: AdminInvite | undefined;
    }) => {
      const granted = await mutateApi(
        path,
        "POST",
        { oid: who.oid },
        IgnoredSchema,
      );
      // D-TL-8: clear the matching invitation; a failure is shown, the grant stands.
      if (who.invite) await cancelInviteCall(who.invite);
      return granted;
    },
    onMutate: () => setNotice(null),
    onSuccess: (_data, who) => {
      setNotice(`${who.name} is now a team lead of ${teamName}`);
      void refresh();
      router.refresh();
    },
    onError: () => {
      void refresh();
      router.refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: async (who: {
      lead: AdminScopeRow;
      name: string;
      invite?: AdminInvite | undefined;
    }) => {
      const revoked = await mutateApi(
        `${path}/${idPath(who.lead.oid)}`,
        "DELETE",
        { version: who.lead.version },
        IgnoredSchema,
      );
      // D-TL-9: the invitation goes with the row's next change.
      if (who.invite) await cancelInviteCall(who.invite);
      return revoked;
    },
    onSuccess: (_data, who) => {
      setRevoking(null);
      setNotice(`${who.name} is no longer a team lead of ${teamName}`);
      void refresh();
      router.refresh();
    },
    onError: () => void refresh(),
  });
  const cancelInvite = useMutation({
    mutationFn: (item: AdminInvite) => cancelInviteCall(item),
    onSuccess: () => {
      setCancelling(null);
      void refresh();
    },
    onError: () => void refresh(),
  });

  if (members === undefined || admins === undefined || invitesQuery.isPending) {
    return <Skeleton className="h-48 w-full" />;
  }

  const { people, unmatched } = mergePeople(members, admins, invites);
  const isCaller = (oid: string) =>
    viewer.oid !== undefined && oid === viewer.oid;
  const results = searching
    ? (directory.data?.items ?? [])
        .filter(
          (r: DirectoryRow) =>
            !admins.some((a) => a.oid === r.oid) && !isCaller(r.oid),
        )
        .slice(0, MAX_RESULTS)
    : [];

  function action(person: Person) {
    const lead = person.lead;
    if (lead?.source === "sso" || isCaller(person.oid)) return null;
    if (lead === undefined) {
      return (
        <ActionButton
          label="Make team lead"
          name={person.name}
          disabled={makeLead.isPending}
          onClick={() => {
            makeLead.reset();
            makeLead.mutate({
              oid: person.oid,
              name: person.name,
              invite: person.invite,
            });
          }}
        />
      );
    }
    return (
      <ActionButton
        label={person.member ? "Make regular member" : "Remove as lead"}
        name={person.name}
        onClick={() => {
          revoke.reset();
          setRevoking(person);
        }}
      />
    );
  }

  const leaving = revoking?.lead;

  // Below md the rows are cards with the same action (Design System).
  const cardRow = "max-md:flex max-md:flex-col max-md:gap-2 max-md:border-b";
  const cardCell = "max-md:block max-md:px-2 max-md:py-1";

  return (
    <div className="flex flex-col gap-4">
      {canSearch ? (
        <div className="flex max-w-[72ch] flex-col gap-2">
          <FormField
            label="Search people"
            hint="Type at least 2 characters of a name or email to find someone outside this team."
          >
            {(props) => (
              <Input
                {...props}
                type="search"
                autoComplete="off"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </FormField>
          {searching && directory.data !== undefined ? (
            results.length === 0 ? (
              <p className="text-muted-foreground text-sm">No one found.</p>
            ) : (
              <ul className="flex flex-col divide-y rounded-md border">
                {results.map((r: DirectoryRow) => {
                  const name = rowName(r);
                  return (
                    <li
                      key={r.oid}
                      className="flex items-center justify-between gap-2 p-2"
                    >
                      <PersonCell name={name} email={r.email} />
                      <ActionButton
                        label="Make team lead"
                        name={name}
                        disabled={makeLead.isPending}
                        onClick={() => {
                          makeLead.reset();
                          makeLead.mutate({ oid: r.oid, name });
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
        </div>
      ) : null}

      {people.length === 0 && unmatched.length === 0 ? (
        <EmptyState title="No members or team leads yet." />
      ) : (
        <Table>
          <TableHeader className="max-md:sr-only">
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((person) => (
              <TableRow key={person.oid} className={cardRow}>
                <TableCell className={cardCell}>
                  <PersonCell name={person.name} email={person.email} />
                </TableCell>
                <TableCell className={cardCell}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={person.lead ? "default" : "outline"}>
                      {person.lead ? "Team lead" : "Member"}
                    </Badge>
                    {person.lead?.source === "sso" ? (
                      <Badge variant="outline">Managed in Entra</Badge>
                    ) : null}
                    {person.invite && !person.lead ? (
                      <span className="text-muted-foreground text-xs">
                        Lead invitation pending
                      </span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className={cardCell}>
                  <div className="flex flex-wrap items-center gap-2">
                    {action(person)}
                    {person.invite && !person.lead && mayCancel ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Cancel invitation ${person.name}`}
                        onClick={() => {
                          cancelInvite.reset();
                          setCancelling(person.invite ?? null);
                        }}
                      >
                        Cancel invitation
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {unmatched.map((item) => (
              <TableRow key={`invite:${item.emailOrUpn}`} className={cardRow}>
                <TableCell className={cardCell}>{item.emailOrUpn}</TableCell>
                <TableCell className={cardCell}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      Invited — not a team lead yet
                    </Badge>
                    {stale.has(item.emailOrUpn.toLowerCase()) ? (
                      <Badge variant="outline">Stale</Badge>
                    ) : null}
                    <span className="text-muted-foreground font-mono text-xs">
                      {formatSydneyDate(item.createdAt)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className={cardCell}>
                  {mayCancel ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Cancel invite ${item.emailOrUpn}`}
                      onClick={() => {
                        cancelInvite.reset();
                        setCancelling(item);
                      }}
                    >
                      Cancel invite
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {makeLead.isError ? (
        <FormError>{accessErrorMessage(makeLead.error)}</FormError>
      ) : null}
      {notice ? <FormStatus>{notice}</FormStatus> : null}

      {cancelling ? (
        <ConfirmDialog
          title="Cancel invite"
          description={`Cancel the invite for ${cancelling.emailOrUpn}? They will not become a team lead at their first sign-in.`}
          confirmLabel="Cancel invite"
          pending={cancelInvite.isPending}
          error={
            cancelInvite.isError ? accessErrorMessage(cancelInvite.error) : null
          }
          onConfirm={() => cancelInvite.mutate(cancelling)}
          onClose={() => setCancelling(null)}
        />
      ) : null}
      {revoking !== null && leaving !== undefined ? (
        <ConfirmDialog
          title={revoking.member ? "Make regular member" : "Remove as lead"}
          description={
            revoking.member
              ? `Make ${revoking.name} a regular member of ${teamName}? They will no longer manage the team.`
              : `Remove ${revoking.name} as a lead of ${teamName}? They will no longer manage the team.`
          }
          confirmLabel={
            revoking.member ? "Make regular member" : "Remove as lead"
          }
          pending={revoke.isPending}
          error={revoke.isError ? accessErrorMessage(revoke.error) : null}
          onConfirm={() =>
            revoke.mutate({
              lead: leaving,
              name: revoking.name,
              invite: revoking.invite,
            })
          }
          onClose={() => setRevoking(null)}
        />
      ) : null}
    </div>
  );
}
