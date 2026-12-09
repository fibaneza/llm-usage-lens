import "server-only";

import { OperationTogglesSchema } from "@llm-usage-lens/shared";
import type {
  LiteLLMOperationName,
  OperationToggles,
} from "@llm-usage-lens/shared";

import { memo } from "@/lib/api/request-memo";
import { getTableName } from "@/lib/dynamodb";

import type { AccessResult, AuditContext } from "../access/result";
import { commitAudited, getItem } from "../access/store";

import { LITELLM_CONFIG_PK, LITELLM_TOGGLES_SK } from "./keys";

// Source: docs/specs/2026-11-10-litellm.md — "Data model additions"
// (OperationToggles at LITELLM#CONFIG / TOGGLES, versioned), "Toggles narrow
// only" and "Guardrail configuration" (a config.yaml value wins over a saved
// one; "reset to defaults" clears the saved values except those of operations
// the file sets, Admin, audited and versioned like any toggle write).

export function getOperationToggles(): Promise<OperationToggles | null> {
  return memo("litellm:toggles", async () => {
    const item = await getItem(LITELLM_CONFIG_PK, LITELLM_TOGGLES_SK);
    if (!item) return null;
    return OperationTogglesSchema.parse({
      version: item.version,
      toggles: item.toggles,
      keyRequestMaxExpiryDays: item.keyRequestMaxExpiryDays,
      updatedAt: item.updatedAt,
    });
  });
}

// Audit snapshots hold name lists only ("createTeam=off").
function summary(toggles: Record<string, boolean>): string[] {
  return Object.entries(toggles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, enabled]) => `${name}=${enabled ? "on" : "off"}`);
}

const ceilingSnapshot = (days: number | undefined): Record<string, number> =>
  days === undefined ? {} : { keyRequestMaxExpiryDays: days };

async function commit(
  action: "litellm.toggles.update" | "litellm.toggles.reset",
  current: OperationToggles | null,
  toggles: Record<string, boolean>,
  keyRequestMaxExpiryDays: number | undefined,
  ctx: AuditContext,
): Promise<AccessResult<OperationToggles>> {
  const value = OperationTogglesSchema.parse({
    version: (current?.version ?? 0) + 1,
    toggles,
    keyRequestMaxExpiryDays,
    updatedAt: ctx.now.toISOString(),
  });
  const result = await commitAudited({
    items: [
      {
        Put: {
          TableName: getTableName(),
          Item: { PK: LITELLM_CONFIG_PK, SK: LITELLM_TOGGLES_SK, ...value },
          ...(current
            ? {
                ConditionExpression: "version = :v",
                ExpressionAttributeValues: { ":v": current.version },
              }
            : { ConditionExpression: "attribute_not_exists(PK)" }),
        },
      },
    ],
    audit: {
      action,
      target: { type: "litellm-toggles", id: "default" },
      ...(current
        ? {
            before: {
              version: current.version,
              toggles: summary(current.toggles),
              ...ceilingSnapshot(current.keyRequestMaxExpiryDays),
            },
          }
        : {}),
      after: {
        version: value.version,
        toggles: summary(value.toggles),
        ...ceilingSnapshot(value.keyRequestMaxExpiryDays),
      },
    },
    ctx,
  });
  return result.ok ? { ok: true, value } : result;
}

// `version: null` creates the item; otherwise it must equal the stored
// version. The new values merge into the saved map.
export async function putOperationToggles(
  input: {
    version: number | null;
    toggles: Partial<Record<LiteLLMOperationName, boolean>>;
    // Key requests (L7 flow 2): kept when a later save omits it.
    keyRequestMaxExpiryDays?: number;
  },
  ctx: AuditContext,
): Promise<AccessResult<OperationToggles>> {
  const current = await getOperationToggles();
  if ((current?.version ?? null) !== input.version) {
    return { ok: false, code: "CONFLICT" };
  }
  const merged: Record<string, boolean> = { ...current?.toggles };
  for (const [name, enabled] of Object.entries(input.toggles)) {
    if (typeof enabled === "boolean") merged[name] = enabled;
  }
  return commit(
    "litellm.toggles.update",
    current,
    merged,
    input.keyRequestMaxExpiryDays ?? current?.keyRequestMaxExpiryDays,
    ctx,
  );
}

export async function resetOperationToggles(
  // `keep` names operations whose saved value survives the reset: the ones
  // config.yaml sets, so removing the key from the file restores the value
  // (System Architecture — Configuration file, A7).
  input: { version: number; keep?: readonly string[] },
  ctx: AuditContext,
): Promise<AccessResult<OperationToggles>> {
  const current = await getOperationToggles();
  if (!current || current.version !== input.version) {
    return { ok: false, code: "CONFLICT" };
  }
  const kept = Object.fromEntries(
    Object.entries(current.toggles).filter(([name]) =>
      input.keep?.includes(name),
    ),
  );
  // The ceiling is a guardrail value, not a toggle: a reset keeps it (the
  // callers of the toggles change it explicitly; L7 flow 2).
  return commit(
    "litellm.toggles.reset",
    current,
    kept,
    current.keyRequestMaxExpiryDays,
    ctx,
  );
}
