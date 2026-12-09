"use client";

import {
  LiteLLMMembersResponseSchema,
  LiteLLMUserDetailResponseSchema,
} from "@llm-usage-lens/shared";
import {
  ChartLine,
  Check,
  RotateCcw,
  SlidersHorizontal,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Wallet,
} from "lucide-react";
import { useQueryStates } from "nuqs";
import { useId, useState } from "react";
import { z } from "zod";

import { ClientOnly } from "@/components/litellm/ClientOnly";
import { formatUsd } from "@/components/charts/chart-data";
import { BudgetBar, budgetPercent } from "@/components/manage/BudgetBar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AcceptInviteDialog } from "@/components/settings/access/AcceptInviteDialog";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  SORT_PARAMS,
  SortableHeader,
} from "@/components/tables/SortableHeader";
import { formatSydneyDate } from "@/lib/sydney-time";
import { ApiRequestError, mutateApi } from "@/lib/query/fetch-api";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchInput } from "@/components/table/SearchInput";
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

import { MEMBER_SORT_COLUMNS, ROLE_LABEL, sortMembers } from "./member-sort";
import { NativeSelect } from "./native-select";
import type { TeamPanelProps } from "./panel-props";
import { EmptyState } from "@/components/display/EmptyState";
import { NotConnected, Unavailable } from "../LiteLLMSection";
import {
  ActionGroup,
  IconActionButton,
  IconButton,
  IconConfirmAction,
  RowFormDialog,
  RowDialogHost,
  useCloseAutoFocus,
  useRowDialogHost,
} from "./icon-actions";
import { ConfirmAction, FormDialog, WriteError } from "./write-parts";
import { DailySpend } from "../DailySpend";
import {
  useLiteLLMQuery,
  useLiteLLMQueryState,
  useUrlRange,
} from "../use-litellm-query";
import { useTeamDetail } from "../use-team-detail";
import { memberPath, teamPath, useTeamWrite } from "./use-team-write";

const NEAR_BUDGET_PERCENT = 80;
const NONE = "—";
const HIDDEN = "Hidden until per-user reporting is approved";
const URL_KEYS = { sort: "msort", dir: "mdir" } as const;

const parsed = (value: string) =>
  value.trim() === "" ? undefined : Number(value);

type Candidate = { oid: string; name: string; email: string };

function AddMember({
  teamId,
  candidates,
}: {
  teamId: string;
  candidates: readonly Candidate[];
}) {
  const { write, pending, error } = useTeamWrite(teamId);
  const [oid, setOid] = useState("");
  return (
    <FormDialog
      label="Add member"
      text="Add member"
      title="Add member"
      description="Add an existing dashboard member to this team."
      submitLabel="Add"
      canSubmit={oid !== ""}
      hideSubmit={candidates.length === 0}
      pending={pending}
      error={error}
      onSubmit={async () => {
        const result = await write(
          teamPath(teamId, "/members"),
          "POST",
          { oid },
          ["members"],
        );
        if (result.ok) setOid("");
        return result.ok;
      }}
    >
      {candidates.length === 0 ? (
        <p className="text-sm">Everyone in this team is already in LiteLLM</p>
      ) : (
        <label className="grid gap-1 text-sm font-medium">
          Member
          <NativeSelect value={oid} onChange={(e) => setOid(e.target.value)}>
            <option value="">Select a member</option>
            {candidates.map((c) => (
              <option key={c.oid} value={c.oid}>
                {c.name} ({c.email})
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
    </FormDialog>
  );
}

function EditMemberLimits({
  teamId,
  oid,
  name,
  budgetEnabled,
  limitsEnabled,
}: {
  teamId: string;
  oid: string;
  name: string;
  budgetEnabled: boolean;
  limitsEnabled: boolean;
}) {
  const host = useRowDialogHost();
  const [local, setLocal] = useState(false);
  const dialog = (close: () => void) => (
    <EditMemberLimitsDialog
      teamId={teamId}
      oid={oid}
      name={name}
      budgetEnabled={budgetEnabled}
      limitsEnabled={limitsEnabled}
      onClose={close}
    />
  );
  return (
    <>
      <IconButton
        label={`Edit limits for ${name}`}
        text="Edit limits"
        icon={SlidersHorizontal}
        onClick={(event) =>
          host ? host(dialog, event.currentTarget) : setLocal(true)
        }
      />
      {!host && local ? dialog(() => setLocal(false)) : null}
    </>
  );
}

// The dialog holds the form state, so with a host it survives a table/cards
// switch (RV-D7).
function EditMemberLimitsDialog({
  teamId,
  oid,
  name,
  budgetEnabled,
  limitsEnabled,
  onClose,
}: {
  teamId: string;
  oid: string;
  name: string;
  budgetEnabled: boolean;
  limitsEnabled: boolean;
  onClose: () => void;
}) {
  const { write, pending, error } = useTeamWrite(teamId);
  const [budget, setBudget] = useState("");
  const [rpm, setRpm] = useState("");
  const [tpm, setTpm] = useState("");
  return (
    <RowFormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`Edit limits for ${name}`}
      submitLabel="Save"
      canSubmit={[budget, rpm, tpm].some((v) => v.trim() !== "")}
      pending={pending}
      error={error}
      onSubmit={async () => {
        const maxBudgetInTeam = parsed(budget);
        if (budgetEnabled && maxBudgetInTeam !== undefined) {
          const result = await write(
            memberPath(teamId, oid, "/budget"),
            "PATCH",
            { maxBudgetInTeam },
            ["members"],
          );
          if (!result.ok) return false;
        }
        const rpmLimit = parsed(rpm);
        const tpmLimit = parsed(tpm);
        if (
          limitsEnabled &&
          (rpmLimit !== undefined || tpmLimit !== undefined)
        ) {
          const result = await write(
            memberPath(teamId, oid, "/limits"),
            "PATCH",
            {
              ...(rpmLimit === undefined ? {} : { rpmLimit }),
              ...(tpmLimit === undefined ? {} : { tpmLimit }),
            },
            ["members"],
          );
          if (!result.ok) return false;
        }
        setBudget("");
        setRpm("");
        setTpm("");
        return true;
      }}
    >
      {budgetEnabled ? (
        <label className="grid gap-1 text-sm font-medium">
          Member budget (USD)
          <Input
            type="number"
            min={0}
            step="any"
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
      ) : null}
      {limitsEnabled ? (
        <>
          <label className="grid gap-1 text-sm font-medium">
            Member requests per minute
            <Input
              type="number"
              min={1}
              step={1}
              value={rpm}
              onChange={(e) => setRpm(e.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Member tokens per minute
            <Input
              type="number"
              min={1}
              step={1}
              value={tpm}
              onChange={(e) => setTpm(e.target.value)}
            />
          </label>
        </>
      ) : null}
    </RowFormDialog>
  );
}

type Member = {
  userId: string;
  email: string;
  oid?: string | undefined;
  spend?: number | undefined;
  state?: "signed-in" | "invited" | "unknown" | undefined;
  identityOid?: string | undefined;
  identityName?: string | undefined;
  identityEmail?: string | undefined;
};

// G1: the member's daily spend for the URL range, read through the existing
// user route only once the dialog is open (Design System - Management pages,
// Team page views and links).
function DailySpendBody({ userId }: { userId: string }) {
  const { keyParts, query } = useUrlRange();
  const result = useLiteLLMQueryState(
    ["user", userId, ...keyParts],
    `/api/litellm/users/${encodeURIComponent(userId)}?${query}`,
    LiteLLMUserDetailResponseSchema,
  );
  if (result.isPending) return <Skeleton className="h-24 w-full" />;
  if (result.isError) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {result.error instanceof Error
          ? result.error.message
          : "Could not load daily spend."}
      </p>
    );
  }
  if (result.data.status === "unavailable") return <Unavailable />;
  return <DailySpend daily={result.data.data.daily ?? []} />;
}

function MemberDailySpend({ userId, name }: { userId: string; name: string }) {
  const host = useRowDialogHost();
  const [local, setLocal] = useState(false);
  const dialog = (close: () => void) => (
    <MemberDailySpendDialog name={name} userId={userId} onClose={close} />
  );
  return (
    <>
      <IconButton
        label={`Daily spend for ${name}`}
        text="Daily spend"
        icon={ChartLine}
        onClick={(event) =>
          host ? host(dialog, event.currentTarget) : setLocal(true)
        }
      />
      {!host && local ? dialog(() => setLocal(false)) : null}
    </>
  );
}

function MemberDailySpendDialog({
  name,
  userId,
  onClose,
}: {
  name: string;
  userId: string;
  onClose: () => void;
}) {
  const closeFocus = useCloseAutoFocus();
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent onCloseAutoFocus={closeFocus}>
        <DialogHeader>
          <DialogTitle>{`Daily spend for ${name}`}</DialogTitle>
          <DialogDescription>
            LiteLLM-reported spend per UTC day for the selected range.
          </DialogDescription>
        </DialogHeader>
        <DailySpendBody userId={userId} />
      </DialogContent>
    </Dialog>
  );
}

const NOT_IN_DASHBOARD =
  "Not a member of this team in the dashboard — add them to reset or manage.";

// INV2 (Access Control - Placing a person by hand; supersedes RS1 D6): the
// action follows the row's state and is offered only to callers who may write
// members (the response carries `state` for them alone). The route enforces the
// matrix again.
function PlaceAction({
  teamId,
  member,
  teamName,
  onAdded,
}: {
  teamId: string;
  member: Member;
  teamName: string;
  onAdded: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const { email, state, identityOid, identityName, identityEmail } = member;
  async function place(body: { oid: string } | { emailOrUpn: string }) {
    setPending(true);
    setError(null);
    try {
      await mutateApi(
        `/api/teams/${encodeURIComponent(teamId)}/members`,
        "POST",
        body,
        z.unknown(),
      );
      await onAdded();
    } catch (caught) {
      if (!(caught instanceof ApiRequestError)) throw caught;
      setError(caught.message);
    } finally {
      setPending(false);
    }
  }
  if (state === "unknown") {
    return (
      <>
        <IconConfirmAction
          label={`Invite ${email}`}
          text="Invite"
          icon={UserPlus}
          title="Invite to team?"
          description={`Invites ${email} to ${teamName}; they join when they first sign in. LiteLLM reported this email and it is not verified. Recorded in the audit log.`}
          disabled={pending}
          onConfirm={() => void place({ emailOrUpn: email })}
        />
        <WriteError message={error} />
      </>
    );
  }
  if (state === "signed-in" && identityOid) {
    return (
      <>
        <IconConfirmAction
          label={`Add to team — ${email}`}
          text="Add to team"
          icon={UserPlus}
          title="Add to team?"
          description={`Adds ${identityName ?? identityEmail ?? email}${identityEmail ? ` (${identityEmail})` : ""} to ${teamName} in the dashboard. They signed in as this person; LiteLLM reported ${email} and it is not verified. Recorded in the audit log.`}
          disabled={pending}
          onConfirm={() => void place({ oid: identityOid })}
        />
        <WriteError message={error} />
      </>
    );
  }
  if (state === "invited") {
    return (
      <>
        <IconActionButton
          label={`Approve ${email}`}
          text="Approve"
          icon={Check}
          disabled={pending}
          onClick={() => setApproving(true)}
        />
        {approving ? (
          <AcceptInviteDialog
            teamId={teamId}
            teamName={teamName}
            inviteKey={email}
            onClose={() => setApproving(false)}
            onAccepted={() => {
              setApproving(false);
              void onAdded();
            }}
          />
        ) : null}
      </>
    );
  }
  return null;
}

// RS2 (D-RS7): the reset-spend confirmation. With resetUserSpend on, it offers
// the user-level reset (all of LiteLLM) next to the default, this team only.
function ResetSpendDialog({
  name,
  userLevel,
  teamReset,
  onTeam,
  onUser,
  onClose,
}: {
  name: string;
  userLevel: boolean;
  teamReset: boolean;
  onTeam: () => void;
  onUser: () => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<"team" | "user">(
    teamReset ? "team" : "user",
  );
  const radioName = useId();
  const closeFocus = useCloseAutoFocus();
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent onCloseAutoFocus={closeFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Reset spend for ${name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {userLevel
              ? `Sets ${name}'s spend to $0.00 in this team, or across all of their teams when the user-level option is chosen. Usage history, cost data and the audit log do not change.`
              : `Sets ${name}'s spend to $0.00. Usage history, cost data and the audit log do not change.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {userLevel ? (
          <fieldset className="grid gap-2 text-sm">
            <legend className="sr-only">Scope of the reset</legend>
            {(
              [
                ...(teamReset ? [["team", "This team only"] as const] : []),
                ["user", "User spend (all of LiteLLM)"] as const,
              ] as const
            ).map(([value, text]) => (
              <label key={value} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={radioName}
                  checked={scope === value}
                  onChange={() => setScope(value)}
                />
                {text}
              </label>
            ))}
          </fieldset>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={scope === "user" && userLevel ? onUser : onTeam}
          >
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// The trigger only when a RowDialogHost wraps the list: the dialog then lives in
// the host, so a table/cards switch never closes it (RV-D7).
function ResetSpendAction({
  name,
  disabled,
  userLevel,
  teamReset,
  onTeam,
  onUser,
}: {
  name: string;
  disabled: boolean;
  userLevel: boolean;
  teamReset: boolean;
  onTeam: () => void;
  onUser: () => void;
}) {
  const host = useRowDialogHost();
  const [local, setLocal] = useState(false);
  const dialog = (close: () => void) => (
    <ResetSpendDialog
      name={name}
      userLevel={userLevel}
      teamReset={teamReset}
      onTeam={onTeam}
      onUser={onUser}
      onClose={close}
    />
  );
  return (
    <>
      <IconButton
        label={`Reset spend for ${name}`}
        text="Reset spend"
        icon={RotateCcw}
        disabled={disabled}
        onClick={(event) =>
          host ? host(dialog, event.currentTarget) : setLocal(true)
        }
      />
      {!host && local ? dialog(() => setLocal(false)) : null}
    </>
  );
}

const ROW_OPERATIONS = [
  "removeTeamMember",
  "resetMemberSpend",
  "resetUserSpend",
  "resetMemberBudget",
  "disableMember",
  "enableMember",
  "setMemberBudget",
  "setMemberLimits",
] as const;

// One action block for a member row, shared by the table and the card layouts.
function MemberActions({
  teamId,
  member,
  name,
  teamName,
  ops,
  pending,
  write,
  canAddToTeam,
  onAdded,
  litellmTeamId,
}: {
  teamId: string;
  member: Member;
  name: string;
  teamName: string;
  ops: ReadonlySet<string>;
  pending: boolean;
  write: ReturnType<typeof useTeamWrite>["write"];
  canAddToTeam: boolean;
  onAdded: () => Promise<void>;
  litellmTeamId: string | undefined;
}) {
  const oid = member.oid;
  const userLevel = ops.has("resetUserSpend");
  const teamReset = ops.has("resetMemberSpend");
  const canReset = teamReset || userLevel;
  const actUser = () =>
    write(
      `/api/litellm/users/${encodeURIComponent(member.userId)}/reset-spend`,
      "POST",
      undefined,
      ["members"],
    );
  const actProxy = (action: string) =>
    litellmTeamId
      ? write(
          `/api/litellm/proxy-teams/${encodeURIComponent(litellmTeamId)}/members/${encodeURIComponent(member.userId)}${action}`,
          "POST",
          undefined,
          ["members"],
        )
      : Promise.resolve();
  const act = (action: string, method: "POST" | "DELETE" = "POST") =>
    oid
      ? write(memberPath(teamId, oid, action), method, undefined, ["members"])
      : Promise.resolve();
  // An undefined spend is the Organisation-cap signal: no per-user reporting.
  const dailySpend = ops.has("getUserDailySpend") && member.spend !== undefined;
  const rowActions = oid ? ROW_OPERATIONS.some((op) => ops.has(op)) : false;
  if (!oid) {
    return (
      <ActionGroup>
        <span
          className="text-muted-foreground max-w-[22ch] truncate text-xs"
          title={NOT_IN_DASHBOARD}
        >
          {NOT_IN_DASHBOARD}
        </span>
        {canAddToTeam ? (
          <PlaceAction
            teamId={teamId}
            member={member}
            teamName={teamName}
            onAdded={onAdded}
          />
        ) : null}
        {dailySpend ? (
          <MemberDailySpend userId={member.userId} name={name} />
        ) : null}
        {litellmTeamId && canReset ? (
          <ResetSpendAction
            name={member.email}
            disabled={pending}
            userLevel={userLevel}
            teamReset={teamReset}
            onTeam={() => void actProxy("/reset-spend")}
            onUser={() => void actUser()}
          />
        ) : null}
        {litellmTeamId && ops.has("resetMemberBudget") ? (
          <IconConfirmAction
            label={`Reset budget for ${member.email}`}
            text="Reset budget"
            icon={Wallet}
            title={`Reset budget for ${member.email}?`}
            description="The member's budget period restarts."
            disabled={pending}
            onConfirm={() => void actProxy("/reset-budget")}
          />
        ) : null}
      </ActionGroup>
    );
  }
  if (!dailySpend && !rowActions) return null;
  return (
    <ActionGroup>
      {dailySpend ? (
        <MemberDailySpend userId={member.userId} name={name} />
      ) : null}
      {oid ? (
        <>
          {canReset ? (
            <ResetSpendAction
              name={name}
              disabled={pending}
              userLevel={userLevel}
              teamReset={teamReset}
              onTeam={() => void act("/reset-spend")}
              onUser={() => void actUser()}
            />
          ) : null}
          {ops.has("resetMemberBudget") ? (
            <IconConfirmAction
              label={`Reset budget for ${name}`}
              text="Reset budget"
              icon={Wallet}
              title={`Reset budget for ${name}?`}
              description="The member's budget period restarts."
              disabled={pending}
              onConfirm={() => void act("/reset-budget")}
            />
          ) : null}
          {ops.has("disableMember") ? (
            <IconActionButton
              label={`Disable ${name}`}
              text="Disable"
              icon={UserX}
              disabled={pending}
              onClick={() => void act("/disable")}
            />
          ) : null}
          {ops.has("enableMember") ? (
            <IconActionButton
              label={`Enable ${name}`}
              text="Enable"
              icon={UserCheck}
              disabled={pending}
              onClick={() => void act("/enable")}
            />
          ) : null}
          {ops.has("setMemberBudget") || ops.has("setMemberLimits") ? (
            <EditMemberLimits
              teamId={teamId}
              oid={oid}
              name={name}
              budgetEnabled={ops.has("setMemberBudget")}
              limitsEnabled={ops.has("setMemberLimits")}
            />
          ) : null}
          {ops.has("removeTeamMember") ? (
            <IconConfirmAction
              label={`Remove ${name}`}
              text="Remove"
              icon={UserMinus}
              title={`Remove ${name}?`}
              description={`Removes ${name} from ${teamName}. Recorded in the audit log.`}
              disabled={pending}
              onConfirm={() => void act("", "DELETE")}
              className="text-destructive ml-1"
            />
          ) : null}
        </>
      ) : null}
    </ActionGroup>
  );
}

function MembersPanelContent({ teamId }: TeamPanelProps) {
  const detail = useTeamDetail(teamId);
  const members = useLiteLLMQuery(
    ["team", teamId, "members"],
    teamPath(teamId, "/members"),
    LiteLLMMembersResponseSchema,
  );
  const { write, refresh, pending, error } = useTeamWrite(teamId);
  const [nearOnly, setNearOnly] = useState(false);
  const [search, setSearch] = useState("");
  const isMobile = useIsMobile();
  const [sortParams] = useQueryStates(SORT_PARAMS, { urlKeys: URL_KEYS });
  if (detail.status === "unavailable" || members.status === "unavailable") {
    return <Unavailable />;
  }
  if (
    detail.data.configured === false ||
    !detail.data.connected ||
    !members.data.connected
  ) {
    return <NotConnected />;
  }
  const ops = new Set(detail.data.enabledOperations);
  const { items, candidates, litellmTeamId, truncated } = members.data;
  const teamName = detail.data.team.alias ?? "this team";
  const term = search.trim().toLowerCase();
  const filtered = items.filter(
    (m) =>
      (!nearOnly ||
        (m.spend !== undefined &&
          m.maxBudget != null &&
          m.maxBudget > 0 &&
          budgetPercent(m.spend, m.maxBudget) >= NEAR_BUDGET_PERCENT)) &&
      (term === "" ||
        (m.name ?? "").toLowerCase().includes(term) ||
        m.email.toLowerCase().includes(term)),
  );
  const shown = sortMembers(
    filtered.map((m) => ({ ...m, id: m.userId, name: m.name ?? m.email })),
    sortParams.sort,
    sortParams.dir === "desc" ? "desc" : "asc",
  );
  const actionProps = (member: Member, name: string) => ({
    teamId,
    member,
    name,
    teamName,
    ops,
    pending,
    write,
    canAddToTeam: candidates !== undefined,
    onAdded: () => refresh(["members"]),
    litellmTeamId,
  });

  const resettable = items.filter((m) => m.oid).length;

  // Bulk reset: the existing per-member route once per member, each audited
  // there (Design System - Management pages, Bulk reset). Stops at the first
  // failure so its message stays visible.
  async function resetAll() {
    for (const member of items) {
      if (!member.oid) continue;
      const result = await write(
        memberPath(teamId, member.oid, "/reset-spend"),
        "POST",
        undefined,
        ["members"],
        { refetch: false },
      );
      if (!result.ok) break;
    }
    await refresh(["members"]);
  }

  return (
    <RowDialogHost>
      <div className="flex flex-col gap-3">
        {ops.has("addTeamMember") ? (
          <div>
            <AddMember teamId={teamId} candidates={candidates ?? []} />
          </div>
        ) : null}
        {truncated ? (
          <p className="text-muted-foreground text-sm">
            The list of signed-in people is truncated, so some members may not
            show an Add to team action.
          </p>
        ) : null}
        {items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              label="Search members"
              hideLabel
              placeholder="Search members"
              delayMs={0}
              value={search}
              onChange={setSearch}
            />
            <Button
              variant="outline"
              size="sm"
              aria-pressed={nearOnly}
              onClick={() => setNearOnly((on) => !on)}
            >
              Near or over budget
            </Button>
            {ops.has("resetMemberSpend") ? (
              <ConfirmAction
                label="Reset spend for all members"
                text="Reset spend for all members"
                title="Reset spend for all members?"
                description={`Resets spend for ${resettable} ${resettable === 1 ? "member" : "members"} to $0.00. Recorded in the audit log.`}
                disabled={pending}
                onConfirm={() => void resetAll()}
              />
            ) : null}
          </div>
        ) : null}
        <WriteError message={error} />
        {items.length === 0 ? (
          <EmptyState size="sm" title="No members in this team." />
        ) : shown.length === 0 ? (
          <EmptyState size="sm" title="No members match" />
        ) : isMobile ? (
          <ul role="list" aria-label="Team members" className="space-y-3">
            {shown.map((member) => {
              const name = member.name ?? member.email;
              const budget = (
                <span className="flex flex-col items-start gap-1 font-mono tabular-nums">
                  {member.maxBudget == null || member.maxBudget <= 0 ? null : (
                    <span>{formatUsd(member.maxBudget)}</span>
                  )}
                  {member.spend === undefined ? null : (
                    <BudgetBar spend={member.spend} budget={member.maxBudget} />
                  )}
                </span>
              );
              return (
                <li
                  key={member.userId}
                  className="bg-card text-card-foreground rounded-card space-y-3 border p-4"
                >
                  <div className="min-w-0 font-medium break-words">{name}</div>
                  <div className="text-muted-foreground text-xs break-words">
                    {member.email}
                  </div>
                  {member.signedIn === false ? (
                    <div className="text-muted-foreground text-xs">
                      Not signed in yet
                    </div>
                  ) : null}
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">Role</dt>
                      <dd>{member.role ? ROLE_LABEL[member.role] : NONE}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">Joined</dt>
                      <dd>{formatSydneyDate(member.joinedAt ?? null, NONE)}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">Spend</dt>
                      <dd className="font-mono tabular-nums">
                        {member.spend === undefined
                          ? HIDDEN
                          : formatUsd(member.spend)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">Budget</dt>
                      <dd>{budget}</dd>
                    </div>
                  </dl>
                  <div className="overflow-x-auto py-1">
                    <MemberActions {...actionProps(member, name)} />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <Table>
            <TableCaption className="sr-only">Team members</TableCaption>
            <TableHeader>
              <TableRow>
                {(
                  [
                    ["member", "Member", undefined],
                    ["role", "Role", undefined],
                    ["joined", "Joined", undefined],
                    ["spend", "Spend", "text-right"],
                    ["budget", "Budget", "text-right"],
                  ] as const
                ).map(([key, label, className]) => (
                  <SortableHeader
                    key={key}
                    sortKey={key}
                    sortKeys={MEMBER_SORT_COLUMNS}
                    urlKeys={URL_KEYS}
                    {...(className ? { className } : {})}
                  >
                    {label}
                  </SortableHeader>
                ))}
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((member) => {
                const name = member.name ?? member.email;
                const budget = (
                  <span className="flex flex-nowrap items-center justify-end gap-2 font-mono whitespace-nowrap tabular-nums">
                    {member.maxBudget == null ||
                    member.maxBudget <= 0 ? null : (
                      <span>{formatUsd(member.maxBudget)}</span>
                    )}
                    {member.spend === undefined ? null : (
                      <BudgetBar
                        spend={member.spend}
                        budget={member.maxBudget}
                      />
                    )}
                  </span>
                );
                return (
                  <TableRow key={member.userId}>
                    <TableCell>
                      <span className="flex max-w-[28ch] min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate" title={name}>
                            {name}
                          </span>
                          {member.signedIn === false ? (
                            <Badge variant="outline" className="shrink-0">
                              Not signed in yet
                            </Badge>
                          ) : null}
                        </span>
                        <span
                          className="text-muted-foreground truncate text-xs"
                          title={member.email}
                        >
                          {member.email}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      {member.role ? ROLE_LABEL[member.role] : NONE}
                    </TableCell>
                    <TableCell>
                      {formatSydneyDate(member.joinedAt ?? null, NONE)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {member.spend === undefined
                        ? HIDDEN
                        : formatUsd(member.spend)}
                    </TableCell>
                    <TableCell>{budget}</TableCell>
                    <TableCell>
                      <MemberActions {...actionProps(member, name)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </RowDialogHost>
  );
}

export function MembersPanel(props: TeamPanelProps) {
  return (
    <ClientOnly>
      <MembersPanelContent {...props} />
    </ClientOnly>
  );
}
