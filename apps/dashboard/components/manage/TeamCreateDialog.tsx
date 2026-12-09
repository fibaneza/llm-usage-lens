"use client";

import {
  CreateAppTeamInputSchema,
  CreateAppTeamResponseSchema,
  OrgUnitsResponseSchema,
  type AppTeam,
} from "@llm-usage-lens/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { NativeSelect } from "@/components/litellm/team/native-select";
import {
  FormField,
  FormError,
} from "@/components/settings/access/form-controls";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiRequestError, fetchApi, mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

const DUPLICATE_NAME = "A team with this name already exists";

type FieldErrors = {
  name?: string;
  departmentId?: string;
  departmentName?: string;
};

// The select's last choice; no department id has this shape.
const NEW_DEPARTMENT = "__new_department__";

// Design System - Management pages, New team (D5, D6; unit M2): admin and
// org-admin only (the page decides who gets the trigger; the route refuses
// everyone else with 403). Outline, because the view's one filled primary
// button belongs to the page.
export function TeamCreateDialog({
  onCreated,
}: {
  onCreated: (team: AppTeam) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [departmentName, setDepartmentName] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);

  const units = useQuery({
    queryKey: queryKeys.access.orgUnits,
    queryFn: () => fetchApi("/api/access/org-units", OrgUnitsResponseSchema),
    enabled: open,
  });
  const departments = units.data?.departments ?? [];
  // With no department at all the name field shows at once, no select.
  const noDepartments = units.isSuccess && departments.length === 0;
  const naming = noDepartments || departmentId === NEW_DEPARTMENT;

  const create = useMutation({
    mutationFn: (body: ReturnType<typeof CreateAppTeamInputSchema.parse>) =>
      mutateApi("/api/teams", "POST", body, CreateAppTeamResponseSchema),
  });

  const reset = () => {
    setName("");
    setDepartmentId("");
    setDepartmentName("");
    setErrors({});
    setFailure(null);
    create.reset();
  };

  const close = () => {
    setOpen(false);
    reset();
  };

  const submit = async () => {
    setFailure(null);
    const parsed = CreateAppTeamInputSchema.safeParse(
      naming ? { name, departmentName } : { name, departmentId },
    );
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "name" && !next.name) {
          next.name =
            name.trim().length === 0
              ? "Enter a team name"
              : "Use 80 characters or fewer";
        }
        if (issue.path[0] === "departmentName" && !next.departmentName) {
          next.departmentName =
            departmentName.trim().length === 0
              ? "Enter a department name"
              : "Use 80 characters or fewer";
        }
        if (issue.path[0] === "departmentId" && !next.departmentId) {
          next.departmentId = "Choose a department";
        }
      }
      setErrors(next);
      return;
    }
    setErrors({});
    try {
      const team = await create.mutateAsync(parsed.data);
      close();
      onCreated(team);
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "CONFLICT") {
        setErrors({ name: DUPLICATE_NAME });
      } else if (error instanceof ApiRequestError && error.status === 400) {
        setErrors({ name: error.message });
      } else if (error instanceof ApiRequestError) {
        setFailure(error.message);
      } else {
        setFailure("Request failed - try again");
      }
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          New team
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>New team</DialogTitle>
            <DialogDescription>
              A team does not need an AWS account. Members, team leads and a
              LiteLLM link are added afterwards.
            </DialogDescription>
          </DialogHeader>
          <FormField label="Team name" error={errors.name}>
            {(props) => (
              <Input
                {...props}
                value={name}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </FormField>
          {noDepartments ? null : (
            <FormField label="Department" error={errors.departmentId}>
              {(props) => (
                <NativeSelect
                  {...props}
                  value={departmentId}
                  disabled={units.isPending}
                  onChange={(e) => setDepartmentId(e.target.value)}
                >
                  <option value="">Select a department</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                  <option value={NEW_DEPARTMENT}>New department…</option>
                </NativeSelect>
              )}
            </FormField>
          )}
          {naming ? (
            <FormField label="Department name" error={errors.departmentName}>
              {(props) => (
                <Input
                  {...props}
                  value={departmentName}
                  autoComplete="off"
                  onChange={(e) => setDepartmentName(e.target.value)}
                />
              )}
            </FormField>
          ) : null}
          {units.isError ? (
            <FormError>Couldn&apos;t load departments</FormError>
          ) : null}
          {failure ? <FormError>{failure}</FormError> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              Create team
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
