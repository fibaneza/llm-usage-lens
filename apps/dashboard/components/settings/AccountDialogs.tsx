"use client";

import {
  COLLECTOR_REGION,
  AccountMetaSchema,
  CreateAccountRequestSchema,
  type CreateAccountRequest,
  UpdateAccountPatchSchema,
  type AccountMeta,
  type UpdateAccountPatch,
} from "@llm-usage-lens/shared";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  AccountForm,
  EMPTY_ACCOUNT_VALUES,
  type AccountFormValues,
  type AccountPickedIds,
  type RegistryPick,
} from "@/components/settings/AccountForm";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useAccounts } from "@/hooks/useAccounts";
import {
  useDeactivateAccount,
  useUpdateAccount,
} from "@/hooks/useAccountMutations";
import { ApiRequestError, mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

type CloseProps = { onClose: () => void };

function errorMessage(error: Error | null): string | null {
  if (!error) return null;
  return error instanceof ApiRequestError
    ? error.message
    : "Request failed — try again";
}

// The body carries names; the server generates departmentId and teamId (D-ST5).
function useCreateAccountRequest() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAccountRequest) =>
      mutateApi("/api/accounts", "POST", input, AccountMetaSchema),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

function distinctPicks(
  rows: ReadonlyArray<{ id: string; name: string }>,
): RegistryPick[] {
  const byId = new Map(rows.map((r) => [r.id, r.name]));
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function distinctTeamPicks(
  rows: ReadonlyArray<{ id: string; name: string; departmentId: string }>,
): RegistryPick[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// One source for both selects on Add and Edit: the account registry. Every
// team in it has an AWS account, so a created team never appears (AF-D3).
function registryPicks(accounts: readonly AccountMeta[]) {
  return {
    departments: distinctPicks(
      accounts.map((a) => ({ id: a.departmentId, name: a.departmentName })),
    ),
    teams: distinctTeamPicks(
      accounts.map((a) => ({
        id: a.teamId,
        name: a.teamName,
        departmentId: a.departmentId,
      })),
    ),
  };
}

// AF-D4: names only what was new.
function addedStatus(
  values: AccountFormValues,
  accounts: readonly AccountMeta[],
): string {
  const parts = [`Added account ${values.accountName}.`];
  if (!accounts.some((a) => a.departmentName === values.departmentName)) {
    parts.push(`New department ${values.departmentName}.`);
  }
  if (
    !accounts.some(
      (a) =>
        a.departmentName === values.departmentName &&
        a.teamName === values.teamName,
    )
  ) {
    parts.push(`New team ${values.teamName}.`);
  }
  return parts.join(" ");
}

export function AddAccountDialog({ onClose }: CloseProps) {
  const create = useCreateAccountRequest();
  const accounts = useAccounts().data ?? [];
  const { departments, teams } = registryPicks(accounts);
  const [status, setStatus] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const formBox = useRef<HTMLDivElement>(null);
  // Rule 60.30: the remount after an add drops focus; return it to the first field.
  useEffect(() => {
    if (formKey > 0) formBox.current?.querySelector("input")?.focus();
  }, [formKey]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add AWS account</DialogTitle>
          <DialogDescription>
            Registers an AWS account so that its Bedrock cost is collected, and
            puts it in a department and a team.
          </DialogDescription>
        </DialogHeader>
        <p role="status" className="text-sm">
          {status}
        </p>
        <div ref={formBox}>
          <AccountForm
            key={formKey}
            initial={EMPTY_ACCOUNT_VALUES}
            schema={CreateAccountRequestSchema.omit({ region: true })}
            submitLabel="Add account"
            pending={create.isPending}
            serverError={errorMessage(create.error)}
            allowNew
            registryDepartments={departments}
            registryTeams={teams}
            note={
              <p className="text-muted-foreground text-sm">
                To make a team that has no AWS account, use Management → Team →
                New team.
              </p>
            }
            onSubmit={(values) =>
              create.mutate(
                { ...values, region: COLLECTOR_REGION },
                {
                  onSuccess: () => {
                    setStatus(addedStatus(values, accounts));
                    setFormKey((k) => k + 1);
                  },
                },
              )
            }
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function EditAccountSheet({
  account,
  onClose,
}: CloseProps & { account: AccountMeta }) {
  const update = useUpdateAccount(account.accountId);
  const accounts = useAccounts().data ?? [];
  const { departments, teams } = registryPicks([account, ...accounts]);
  const initial: AccountFormValues = {
    accountId: account.accountId,
    accountName: account.accountName,
    departmentName: account.departmentName,
    teamName: account.teamName,
  };

  function submit(values: AccountFormValues, ids?: AccountPickedIds) {
    const patch: UpdateAccountPatch = {};
    if (values.accountName !== account.accountName) {
      patch.accountName = values.accountName;
    }
    if (ids && ids.departmentId !== account.departmentId) {
      patch.departmentId = ids.departmentId;
      patch.departmentName = values.departmentName;
    }
    if (ids && ids.teamId !== account.teamId) {
      patch.teamId = ids.teamId;
      patch.teamName = values.teamName;
    }
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    update.mutate(patch, { onSuccess: onClose });
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Edit account</SheetTitle>
          <SheetDescription>
            The account ID is fixed once an account is registered.
          </SheetDescription>
        </SheetHeader>
        <div className="overflow-y-auto px-4 pb-4">
          <AccountForm
            initial={initial}
            schema={UpdateAccountPatchSchema}
            submitLabel="Save changes"
            accountIdReadOnly
            registryDepartments={departments}
            registryTeams={teams}
            initialIds={{
              departmentId: account.departmentId,
              teamId: account.teamId,
            }}
            pending={update.isPending}
            serverError={errorMessage(update.error)}
            onSubmit={submit}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function DeactivateAccountDialog({
  account,
  onClose,
}: CloseProps & { account: AccountMeta }) {
  const deactivate = useDeactivateAccount(account.accountId);
  const error = errorMessage(deactivate.error);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Deactivate account</DialogTitle>
          <DialogDescription>
            {`Deactivate ${account.accountName}? The collector stops reading it; its history is kept.`}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deactivate.isPending}
            onClick={() => deactivate.mutate(undefined, { onSuccess: onClose })}
          >
            Deactivate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
