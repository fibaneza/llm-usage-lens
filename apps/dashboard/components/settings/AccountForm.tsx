"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { z } from "zod";

import { FieldHelp } from "@/components/display/FieldHelp";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

export type AccountFieldKey =
  | "accountId"
  | "accountName"
  | "departmentName"
  | "teamName";

export type AccountFormValues = Record<AccountFieldKey, string>;

export const EMPTY_ACCOUNT_VALUES: AccountFormValues = {
  accountId: "",
  accountName: "",
  departmentName: "",
  teamName: "",
};

// A team pick carries its department: the Team select lists only the picked
// department's teams (Design System -- Add account, AF-D3).
export type RegistryPick = { id: string; name: string; departmentId?: string };

// Ids picked from the registry (Edit): the body carries ids and names.
export type AccountPickedIds = { departmentId: string; teamId: string };

// The select value of the "New ..." choice; never a registry id.
const NEW = "__new__";

type AccountFormProps = {
  initial: AccountFormValues;
  // The shared Zod schema the values are validated against (Rule 60.16).
  schema: z.ZodType;
  submitLabel: string;
  accountIdReadOnly?: boolean;
  pending: boolean;
  serverError: string | null;
  // Add only: the last choice of each select is "New department..." / "New team..."
  // (AF-D2, AF-D6).
  allowNew?: boolean;
  // The registry lists feeding both selects (AF-D3).
  registryDepartments?: readonly RegistryPick[];
  registryTeams?: readonly RegistryPick[];
  // Edit: the initial ids select the account's current department and team.
  initialIds?: AccountPickedIds;
  // Rendered under the fields, above the button (AF-D1).
  note?: ReactNode;
  onSubmit: (values: AccountFormValues, ids?: AccountPickedIds) => void;
};

function isFieldKey(key: unknown): key is AccountFieldKey {
  return (
    key === "accountId" ||
    key === "accountName" ||
    key === "departmentName" ||
    key === "teamName"
  );
}

export function AccountForm({
  initial,
  schema,
  submitLabel,
  accountIdReadOnly = false,
  pending,
  serverError,
  allowNew = false,
  registryDepartments = [],
  registryTeams = [],
  initialIds,
  note,
  onSubmit,
}: AccountFormProps) {
  const formId = useId();
  const [values, setValues] = useState<AccountFormValues>(initial);
  const [deptSel, setDeptSel] = useState(initialIds?.departmentId ?? "");
  const [teamSel, setTeamSel] = useState(initialIds?.teamId ?? "");
  const [errors, setErrors] = useState<
    Partial<Record<AccountFieldKey, string>>
  >({});

  const hasDepartments = registryDepartments.length > 0;
  const newDepartment = !hasDepartments || deptSel === NEW;
  const showTeamSelect = hasDepartments && deptSel !== NEW;
  const newTeam = newDepartment || teamSel === NEW;
  const teamMissing = !allowNew && teamSel === "";
  const teamsOfDepartment = registryTeams.filter(
    (t) => t.departmentId === undefined || t.departmentId === deptSel,
  );

  function set(key: AccountFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function pickDepartment(value: string) {
    setDeptSel(value);
    if (value === NEW || value === "") {
      set("departmentName", "");
      setTeamSel("");
      set("teamName", "");
      return;
    }
    const picked = registryDepartments.find((d) => d.id === value);
    set("departmentName", picked?.name ?? "");
    const kept =
      initialIds?.departmentId === value
        ? registryTeams.find((t) => t.id === initialIds.teamId)
        : undefined;
    setTeamSel(kept?.id ?? "");
    set("teamName", kept?.name ?? "");
  }

  function pickTeam(value: string) {
    setTeamSel(value);
    if (value === NEW || value === "") {
      set("teamName", "");
      return;
    }
    set("teamName", registryTeams.find((t) => t.id === value)?.name ?? "");
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = schema.safeParse(values);
    if (!parsed.success) {
      const next: Partial<Record<AccountFieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (isFieldKey(key) && next[key] === undefined) {
          next[key] = issue.message;
        }
      }
      setErrors(next);
      return;
    }
    setErrors({});
    onSubmit(
      values,
      initialIds ? { departmentId: deptSel, teamId: teamSel } : undefined,
    );
  }

  function textField(key: AccountFieldKey, label: string, help?: ReactNode) {
    const id = `${formId}-${key}`;
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1">
          <label htmlFor={id} className="text-sm font-medium">
            {label}
          </label>
          {help}
        </div>
        <Input
          id={id}
          value={values[key]}
          readOnly={key === "accountId" && accountIdReadOnly}
          className="min-w-0"
          aria-invalid={errors[key] !== undefined}
          aria-describedby={errors[key] ? `${id}-error` : undefined}
          onChange={(e) => set(key, e.target.value)}
        />
        {errorLine(key)}
      </div>
    );
  }

  function errorLine(key: AccountFieldKey) {
    const error = errors[key];
    if (!error) return null;
    return (
      <p
        id={`${formId}-${key}-error`}
        role="alert"
        className="text-destructive text-sm"
      >
        {error}
      </p>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="flex max-w-[72ch] flex-col gap-4"
    >
      {textField("accountId", "AWS account ID")}
      {textField(
        "accountName",
        "Account name",
        <FieldHelp field="Account name">
          A label for this AWS account, for example its alias. It is not the
          team&apos;s name.
        </FieldHelp>,
      )}

      <div className="flex flex-col gap-1.5">
        {hasDepartments ? (
          <>
            <label
              htmlFor={`${formId}-department`}
              className="text-sm font-medium"
            >
              Department
            </label>
            <NativeSelect
              id={`${formId}-department`}
              value={deptSel}
              onChange={(e) => pickDepartment(e.target.value)}
            >
              {deptSel === "" ? (
                <option value="">Pick a department</option>
              ) : null}
              {registryDepartments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
              {allowNew ? <option value={NEW}>New department…</option> : null}
            </NativeSelect>
          </>
        ) : null}
        {allowNew && newDepartment ? (
          <>
            <label
              htmlFor={`${formId}-departmentName`}
              className="text-sm font-medium"
            >
              Department name
            </label>
            <Input
              id={`${formId}-departmentName`}
              value={values.departmentName}
              className="min-w-0"
              aria-invalid={errors.departmentName !== undefined}
              aria-describedby={
                errors.departmentName
                  ? `${formId}-departmentName-error`
                  : undefined
              }
              onChange={(e) => set("departmentName", e.target.value)}
            />
          </>
        ) : null}
        {errorLine("departmentName")}
      </div>

      <div className="flex flex-col gap-1.5">
        {showTeamSelect ? (
          <>
            <div className="flex items-center gap-1">
              <label htmlFor={`${formId}-team`} className="text-sm font-medium">
                Team
              </label>
              <TeamHelp />
            </div>
            <NativeSelect
              id={`${formId}-team`}
              value={teamSel}
              onChange={(e) => pickTeam(e.target.value)}
            >
              {teamSel === "" ? <option value="">Pick a team</option> : null}
              {teamsOfDepartment.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {allowNew && deptSel !== "" ? (
                <option value={NEW}>New team…</option>
              ) : null}
            </NativeSelect>
          </>
        ) : null}
        {allowNew && newTeam ? (
          <>
            <div className="flex items-center gap-1">
              <label
                htmlFor={`${formId}-teamName`}
                className="text-sm font-medium"
              >
                Team name
              </label>
              {showTeamSelect ? null : <TeamHelp />}
            </div>
            <Input
              id={`${formId}-teamName`}
              value={values.teamName}
              className="min-w-0"
              aria-invalid={errors.teamName !== undefined}
              aria-describedby={
                errors.teamName ? `${formId}-teamName-error` : undefined
              }
              onChange={(e) => set("teamName", e.target.value)}
            />
          </>
        ) : null}
        {errorLine("teamName")}
      </div>

      {note}
      {serverError ? (
        <p role="alert" className="text-destructive text-sm">
          {serverError}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || teamMissing}>
        {submitLabel}
      </Button>
    </form>
  );
}

function TeamHelp() {
  return (
    <FieldHelp field="Team">
      The team whose cost this account counts towards. A team made under
      Management → Team cannot hold an AWS account.
    </FieldHelp>
  );
}
