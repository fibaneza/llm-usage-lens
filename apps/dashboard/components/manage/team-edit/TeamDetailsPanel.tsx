"use client";

import {
  AppTeamNameSchema,
  AppTeamSchema,
  OrgUnitsResponseSchema,
} from "@llm-usage-lens/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { NativeSelect } from "@/components/litellm/team/native-select";
import {
  FormField,
  FormError,
} from "@/components/settings/access/form-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, fetchApi, mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

const DUPLICATE_NAME = "A team with this name already exists";
const STALE_TEAM = "This team changed since you opened it. Review and save.";

export type TeamEditTarget = {
  teamId: string;
  name: string;
  departmentId: string;
  version: number;
};

type FieldErrors = {
  name?: string;
  departmentId?: string;
  departmentName?: string;
};

// The select's last choice; no department id has this shape.
const NEW_DEPARTMENT = "__new_department__";

// Design System - Team page, round 4 (unit TM2), Details; round 3 (TP1), Edit
// team; Access Control - Edit a created team (T-TP3, T-TM5). The page decides
// who gets the panel; the route refuses everyone else with 403. A save re-reads
// the lists on screen (D-R4-5, T-TM6).
export function TeamDetailsPanel({
  team,
  readOnly = false,
}: {
  team: TeamEditTarget;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState(team.name);
  const [departmentId, setDepartmentId] = useState(team.departmentId);
  const [departmentName, setDepartmentName] = useState("");
  const [version, setVersion] = useState(team.version);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);

  const units = useQuery({
    queryKey: queryKeys.access.orgUnits,
    queryFn: () => fetchApi("/api/access/org-units", OrgUnitsResponseSchema),
  });
  const departments = units.data?.departments ?? [];
  const naming = departmentId === NEW_DEPARTMENT;
  const known = departments.some((d) => d.id === departmentId);

  const update = useMutation({
    mutationFn: (
      body: { name: string; version: number } & (
        | { departmentId: string }
        | { departmentName: string }
      ),
    ) =>
      mutateApi(
        `/api/teams/${encodeURIComponent(team.teamId)}`,
        "PATCH",
        body,
        AppTeamSchema,
      ),
  });

  const submit = async () => {
    setFailure(null);
    const parsedName = AppTeamNameSchema.safeParse(name);
    if (!parsedName.success) {
      setErrors({
        name:
          name.trim().length === 0
            ? "Enter a team name"
            : "Use 80 characters or fewer",
      });
      return;
    }
    if (departmentId === "") {
      setErrors({ departmentId: "Choose a department" });
      return;
    }
    const newName = departmentName.trim();
    if (naming && (newName.length === 0 || newName.length > 80)) {
      setErrors({
        departmentName:
          newName.length === 0
            ? "Enter a department name"
            : "Use 80 characters or fewer",
      });
      return;
    }
    setErrors({});
    try {
      const saved = await update.mutateAsync({
        name: parsedName.data,
        ...(naming ? { departmentName: newName } : { departmentId }),
        version,
      });
      setVersion(saved.version);
      void queryClient.invalidateQueries({ queryKey: queryKeys.access.all });
      router.refresh();
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 409) {
        if (error.message === DUPLICATE_NAME) {
          setErrors({ name: DUPLICATE_NAME });
        } else {
          setFailure(STALE_TEAM);
          router.refresh();
        }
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
    <form
      className="grid max-w-[72ch] gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!readOnly) void submit();
      }}
    >
      <FormField label="Team name" error={errors.name}>
        {(props) => (
          <Input
            {...props}
            value={name}
            readOnly={readOnly}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </FormField>
      <FormField label="Department" error={errors.departmentId}>
        {(props) => (
          <NativeSelect
            {...props}
            value={departmentId}
            disabled={readOnly || units.isPending}
            onChange={(e) => setDepartmentId(e.target.value)}
          >
            {known ? null : (
              <option value={departmentId}>{departmentId}</option>
            )}
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            {readOnly ? null : (
              <option value={NEW_DEPARTMENT}>New department…</option>
            )}
          </NativeSelect>
        )}
      </FormField>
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
      {readOnly ? null : (
        <div>
          <Button type="submit" size="sm" disabled={update.isPending}>
            Save
          </Button>
        </div>
      )}
    </form>
  );
}
