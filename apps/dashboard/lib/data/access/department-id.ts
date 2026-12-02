import "server-only";

import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { GSI1_NAME } from "@llm-usage-lens/shared";
import type { AccountMeta, AppTeam } from "@llm-usage-lens/shared";

import { BadRequestError } from "@/lib/api/respond";
import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import { GROUPMAPS_GSI1PK, META_SK, adminsGsi1pk, visibilityPk } from "./keys";
import { getItem } from "./store";

// Source: docs/specs/2026-05-15-data-model.md - "Departments (unit DP1,
// 2026-12-02)", DP-D2 (the one name-to-id function) and DP-D3 (a new
// department never inherits old access; `reservedIds` is a per-candidate check
// read uncached, Rule 60.10).
export type DepartmentChoice = {
  departmentId: string;
  departmentName: string;
  created: boolean;
};

export type IsReserved = (departmentId: string) => Promise<boolean>;

const NO_LETTER = "Department name must contain a letter or digit";

// NFC, trimmed, inner whitespace collapsed, lower-cased (T-DP-T3).
export const normalizeDepartmentName = (name: string): string =>
  name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

const slugOf = (normalized: string): string =>
  (normalized.match(/[a-z0-9]+/g) ?? []).join("-");

async function departmentMappingIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk",
        ExpressionAttributeValues: { ":pk": GROUPMAPS_GSI1PK },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const target = item.target as { type?: string; id?: string } | undefined;
      if (target?.type === "department" && typeof target.id === "string") {
        ids.add(target.id);
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return ids;
}

// One check per request: the group mappings are read at most once, on the
// first candidate; the scope/invite query and the visibility read are per
// candidate. Nothing is cached across requests.
export function createIsReserved(): IsReserved {
  let mappings: Promise<Set<string>> | undefined;
  return async (departmentId) => {
    const [scopes, visibility] = await Promise.all([
      getDocumentClient().send(
        new QueryCommand({
          TableName: getTableName(),
          IndexName: GSI1_NAME,
          KeyConditionExpression: "gsi1pk = :pk",
          ExpressionAttributeValues: {
            ":pk": adminsGsi1pk("department", departmentId),
          },
          Limit: 1,
        }),
      ),
      getItem(visibilityPk("department", departmentId), META_SK),
    ]);
    if ((scopes.Items?.length ?? 0) > 0 || visibility !== null) return true;
    mappings ??= departmentMappingIds();
    return (await mappings).has(departmentId);
  };
}

export async function departmentIdFor(
  name: string,
  accounts: readonly AccountMeta[],
  appTeams: readonly AppTeam[],
  isReserved: IsReserved,
): Promise<DepartmentChoice> {
  const key = normalizeDepartmentName(name);
  const slug = slugOf(key);
  if (slug === "") {
    throw new BadRequestError([
      { code: "custom", message: NO_LETTER, path: [], input: name },
    ]);
  }
  const known = [...accounts, ...appTeams];
  const match = known.find(
    (d) => normalizeDepartmentName(d.departmentName) === key,
  );
  if (match) {
    return {
      departmentId: match.departmentId,
      departmentName: match.departmentName,
      created: false,
    };
  }
  const taken = new Set(known.map((d) => d.departmentId));
  const base = `dept-${slug}`;
  let id = base;
  for (let n = 2; taken.has(id) || (await isReserved(id)); n += 1) {
    id = `${base}-${n}`;
  }
  return { departmentId: id, departmentName: name, created: true };
}

// A team body names a department by id or by name (T-DP3: exactly one).
// An id must exist in the registry or among created teams; null otherwise.
export async function resolveTeamDepartment(
  input: { departmentId: string } | { departmentName: string },
  accounts: readonly AccountMeta[],
  appTeams: readonly AppTeam[],
): Promise<DepartmentChoice | null> {
  if ("departmentName" in input) {
    return departmentIdFor(
      input.departmentName,
      accounts,
      appTeams,
      createIsReserved(),
    );
  }
  const found = [...accounts, ...appTeams].find(
    (d) => d.departmentId === input.departmentId,
  );
  return found
    ? {
        departmentId: found.departmentId,
        departmentName: found.departmentName,
        created: false,
      }
    : null;
}
