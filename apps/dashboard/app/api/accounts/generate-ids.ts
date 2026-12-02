import type { AccountMeta, AppTeam } from "@llm-usage-lens/shared";

import {
  createIsReserved,
  departmentIdFor,
  normalizeDepartmentName,
} from "@/lib/data/access/department-id";

// D-ST5 (data-model spec - API Routes, POST /api/accounts): the server slugs
// the name and makes it unique; an identical existing name reuses its id. The
// department id comes from departmentIdFor (Departments, DP-D2, DP-D3: the one
// department slug rule, unique against accounts, created teams, reserved ids).
const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "x";

function uniqueId(prefix: string, name: string, taken: Set<string>): string {
  const base = `${prefix}-${slug(name)}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

// A team id is reused only for the same team name in the same department
// (ids are unique per department).
export async function generateAccountIds(
  names: { departmentName: string; teamName: string },
  accounts: readonly AccountMeta[],
  appTeams: readonly AppTeam[],
): Promise<{
  departmentId: string;
  departmentName: string;
  teamId: string;
}> {
  const { departmentId, departmentName } = await departmentIdFor(
    names.departmentName,
    accounts,
    appTeams,
    createIsReserved(),
  );
  const teamKey = normalizeDepartmentName(names.teamName);
  const teamId =
    accounts.find(
      (a) =>
        a.departmentId === departmentId &&
        normalizeDepartmentName(a.teamName) === teamKey,
    )?.teamId ??
    uniqueId("team", names.teamName, new Set(accounts.map((a) => a.teamId)));
  return { departmentId, departmentName, teamId };
}
