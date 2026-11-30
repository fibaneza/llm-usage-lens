import "server-only";

import { isReservedTeamId } from "@llm-usage-lens/shared";

import { getTableName } from "@/lib/dynamodb";

import type { TransactItem } from "./audit";
import { META_SK, appTeamPk } from "./keys";
import type { AccessErrorCode } from "./result";

// Source: docs/specs/2026-11-10-access-control.md - "Delete a created team"
// (unit TD1, "No orphan"). A write that puts an item on a created team adds
// this check to its transaction: the team item must exist and must not be
// marked `deleting`. The delete marks the team before it reads what is left,
// so each such write either commits before the mark (and blocks the delete) or
// is refused here. The check stamps `lastAddedAt` (never `version`) so the
// delete can refuse a team that changed in the last 10 seconds (agent decision
// 2026-12-01). `now` null only checks: the visibility item goes with the team. A registry team has no team item and is not guarded.
const LIVE = "attribute_exists(PK) AND attribute_not_exists(deleting)";

export function withLiveTeam(
  items: TransactItem[],
  teamId: string,
  now: Date | null,
  conflictCodes: Partial<Record<number, AccessErrorCode>> = {},
): {
  items: TransactItem[];
  conflictCodes: Partial<Record<number, AccessErrorCode>>;
} {
  if (!isReservedTeamId(teamId)) return { items, conflictCodes };
  return {
    items: [
      ...items,
      {
        ...(now === null
          ? {
              ConditionCheck: {
                TableName: getTableName(),
                Key: { PK: appTeamPk(teamId), SK: META_SK },
                ConditionExpression: LIVE,
              },
            }
          : {
              Update: {
                TableName: getTableName(),
                Key: { PK: appTeamPk(teamId), SK: META_SK },
                UpdateExpression: "SET lastAddedAt = :la",
                ConditionExpression: LIVE,
                ExpressionAttributeValues: { ":la": now.toISOString() },
              },
            }),
      },
    ],
    conflictCodes: { ...conflictCodes, [items.length]: "NOT_FOUND" },
  };
}
