"use client";

import { AdminScopeRowSchema } from "@llm-usage-lens/shared";
import type { AdminScopeRow, PendingItem } from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";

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
import { TeamLeadsList } from "@/components/settings/access/TeamLeadsList";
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
// and lifecycle" (an admin scope covers a team or a department), "Permission
// matrix" (department scopes: internal-admin and internal-org-admin only),
// "Identity, SSO mapping and defaults" (SSO scopes are read-only), "API routes
// (additions)". The write routes enforce the matrix again (Rule 10.3).
const EmailSchema = z.email("Enter a valid email address");

type AdminInvite = PendingItem & { kind: "adminScope" };

type ScopeOption = {
  key: string;
  type: "team" | "department";
  id: string;
  label: string;
};

function scopePath(type: "team" | "department", id: string) {
  return `/api/${type === "team" ? "teams" : "departments"}/${idPath(id)}/admins`;
}

export function TeamAdminsSection({
  viewer,
  teamId,
}: {
  viewer: AccessViewer;
  // Unit TM1 (D-TM2): the team page's team; no scope chooser, no department.
  // Unit TL1: with a team the list is the merged members-and-leads table.
  teamId?: string;
}) {
  if (teamId !== undefined) {
    return <TeamLeadsList viewer={viewer} teamId={teamId} />;
  }
  return <ScopeAdminsSection viewer={viewer} />;
}

function ScopeAdminsSection({ viewer }: { viewer: AccessViewer }) {
  const capabilities = accessCapabilities(viewer);
  const queryClient = useQueryClient();
  const router = useRouter();
  const orgUnits = sectionData(useOrgUnits());

  const [chosen, setChosen] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<AdminScopeRow | null>(null);
  const [cancelling, setCancelling] = useState<AdminInvite | null>(null);

  const options: ScopeOption[] = orgUnits
    ? [
        ...orgUnits.teams.map((t) => ({
          key: `team:${t.id}`,
          type: "team" as const,
          id: t.id,
          label: `Team: ${t.name}`,
        })),
        ...(capabilities.grantDepartmentAdmin
          ? orgUnits.departments.map((d) => ({
              key: `department:${d.id}`,
              type: "department" as const,
              id: d.id,
              label: `Department: ${d.name}`,
            }))
          : []),
      ]
    : [];
  const scope = options.find((o) => o.key === chosen) ?? options[0];

  const adminsQuery = useQuery({
    queryKey: queryKeys.access.admins(scope?.key),
    queryFn: () =>
      fetchAllPages(
        scopePath(scope?.type ?? "team", scope?.id ?? ""),
        AdminScopeRowSchema,
      ),
    enabled: scope !== undefined,
  });
  const admins = sectionData(adminsQuery);
  // Unit TM2 (Access Control - "Invites in the member list"): the admin invites
  // of the scope join the list; the read has no ?teamId= (that keeps member
  // invitations only). A failing read leaves the admins.
  const invitesQuery = usePendingInvites(undefined, scope !== undefined);
  const invites = (invitesQuery.data ?? []).filter(
    (i): i is AdminInvite =>
      i.kind === "adminScope" &&
      i.scopeType === scope?.type &&
      i.scopeId === scope.id,
  );
  const staleQuery = useStaleInvites(undefined, scope !== undefined);
  const stale = staleKeys(
    staleQuery.data,
    (r) =>
      r.kind === "adminScope" &&
      r.scopeType === scope?.type &&
      r.scopeId === scope?.id,
  );
  // Cancel follows the grant and remove rows: a team scope for the callers of
  // the team (admin, org-admin, a lead or department admin in scope), a
  // department scope for admin and org-admin only. The routes decide again.
  const mayCancel = (invite: AdminInvite): boolean => {
    if (invite.scopeType === "department") {
      return capabilities.grantDepartmentAdmin;
    }
    const team = orgUnits?.teams.find((t) => t.id === invite.scopeId);
    return (
      team !== undefined &&
      canAcceptInvite(viewer, { id: team.id, departmentId: team.departmentId })
    );
  };

  // D-R4-5: a write re-reads every access list.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.access.all });

  const add = useMutation({
    mutationFn: (emailOrUpn: string) =>
      mutateApi(
        scopePath(scope?.type ?? "team", scope?.id ?? ""),
        "POST",
        { emailOrUpn },
        IgnoredSchema,
      ),
    onSuccess: (_data, emailOrUpn) => {
      setEmail("");
      setNotice(
        `${emailOrUpn} is pending and becomes a department admin at their first sign-in.`,
      );
      void refresh();
    },
  });
  const cancelInvite = useMutation({
    mutationFn: (invite: AdminInvite) =>
      mutateApi(
        `${scopePath(invite.scopeType, invite.scopeId)}/${idPath(invite.emailOrUpn)}`,
        "DELETE",
        { version: invite.version },
        IgnoredSchema,
      ),
    onSuccess: () => {
      setCancelling(null);
      void refresh();
    },
    onError: () => void refresh(),
  });
  const revoke = useMutation({
    mutationFn: (admin: AdminScopeRow) =>
      mutateApi(
        `${scopePath(admin.scopeType, admin.scopeId)}/${idPath(admin.oid)}`,
        "DELETE",
        { version: admin.version },
        IgnoredSchema,
      ),
    onSuccess: () => {
      setRevoking(null);
      void refresh();
      router.refresh();
    },
    onError: () => void refresh(),
  });

  if (orgUnits === undefined) {
    return <Skeleton className="h-48 w-full" />;
  }
  if (scope === undefined) return <EmptyState title="No teams to manage." />;
  if (admins === undefined || invitesQuery.isPending) {
    return <Skeleton className="h-48 w-full" />;
  }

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

  return (
    <div className="flex flex-col gap-4">
      <FormField label="Scope">
        {(props) => (
          <div className="max-w-[72ch]">
            <NativeSelect
              {...props}
              value={scope.key}
              onChange={(e) => {
                setChosen(e.target.value);
                setNotice(null);
                add.reset();
              }}
            >
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </FormField>

      {admins.length === 0 && invites.length === 0 ? (
        <EmptyState title={`No admins for this ${scope.type} yet.`} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="bg-card sticky right-0 w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {admins.map((admin) => {
              const name = rowName(admin);
              const mail = admin.email;
              return (
                <TableRow key={admin.oid}>
                  <TableCell>
                    <div className="flex min-w-0 flex-col break-words">
                      <span>{name}</span>
                      {mail && mail !== name ? (
                        <span className="text-muted-foreground text-xs">
                          {mail}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {admin.source === "sso" ? (
                      <Badge variant="outline">Managed in Entra</Badge>
                    ) : (
                      <Badge variant="outline">Added here</Badge>
                    )}
                  </TableCell>
                  <TableCell className="bg-card sticky right-0 w-10">
                    {admin.source === "ui" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Revoke admin ${name}`}
                        onClick={() => {
                          revoke.reset();
                          setRevoking(admin);
                        }}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
            {invites.map((invite) => (
              <TableRow key={`invite:${invite.emailOrUpn}`}>
                <TableCell>{invite.emailOrUpn}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      Invited — not a team lead yet
                    </Badge>
                    {stale.has(invite.emailOrUpn.toLowerCase()) ? (
                      <Badge variant="outline">Stale</Badge>
                    ) : null}
                    <span className="text-muted-foreground font-mono text-xs">
                      {formatSydneyDate(invite.createdAt)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="bg-card sticky right-0">
                  {mayCancel(invite) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Cancel invite ${invite.emailOrUpn}`}
                      onClick={() => {
                        cancelInvite.reset();
                        setCancelling(invite);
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

      {scope.type === "department" ? (
        <form
          onSubmit={submit}
          noValidate
          className="flex max-w-[72ch] flex-col gap-3"
        >
          <h3 className="text-sm font-medium">
            Invite someone who has no record yet
          </h3>
          <FormField label="Work email or UPN" error={emailError}>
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
              Add department admin
            </Button>
          </div>
          {add.isError ? (
            <FormError>{accessErrorMessage(add.error)}</FormError>
          ) : null}
        </form>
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
      {revoking ? (
        <ConfirmDialog
          title="Revoke admin"
          description={`Revoke ${rowName(revoking)} as an admin of this ${revoking.scopeType}?`}
          confirmLabel="Revoke"
          pending={revoke.isPending}
          error={revoke.isError ? accessErrorMessage(revoke.error) : null}
          onConfirm={() => revoke.mutate(revoking)}
          onClose={() => setRevoking(null)}
        />
      ) : null}
    </div>
  );
}
