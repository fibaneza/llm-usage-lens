import "server-only";

import { randomBytes } from "node:crypto";

import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { trace } from "@opentelemetry/api";
import { auditCategory, isReservedTeamId } from "@llm-usage-lens/shared";
import type {
  AdminScope,
  AuditRecord,
  GroupMapping,
  MemberAffiliation,
  PendingItem,
} from "@llm-usage-lens/shared";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";
import type { SignedInIdentity } from "@/lib/auth/master-user";
import { resolveSignIn } from "@/lib/auth/sign-in-resolution";
import type {
  ScopeRef,
  SignInPlan,
  SsoFlags,
} from "@/lib/auth/sign-in-resolution";

import { auditPutItem } from "./audit";
import type { TransactItem } from "./audit";
import { deliverAuditLine } from "./audit-delivery";
import { listAdminScopes } from "./admin-scopes";
import { getAffiliation } from "./affiliations";
import { listGroupMappings } from "./group-mappings";
import {
  getIdentityLink,
  getLiteLLMUserOwner,
  writeLiteLLMUserLink,
} from "./identity-links";
import {
  AFFILIATION_SK,
  adminScopeSk,
  adminsGsi1pk,
  appTeamPk,
  identPk,
  membersGsi1pk,
  pendingPk,
} from "./keys";
import {
  SSO_KEY_PREFIX,
  emailKeyOf,
  entraIdOf,
  normalizeEmail,
  ssoPendingKey,
} from "./litellm-match";
import { listPendingFor } from "./pending";
import { withLiveTeam } from "./team-guard";
import {
  getPendingLiteLLMLink,
  removePendingLiteLLMLink,
} from "./pending-litellm-links";
import type { AccessResult, AuditContext, Page } from "./result";
import { getItem } from "./store";
import { bindPasswordUserOnEntraSignIn } from "./sso-binding";

// Source: docs/specs/2026-11-10-access-control.md — "Identity, SSO mapping and
// defaults" (resolution at every sign-in), "Membership" Joiner (bind on the
// tenant and the lower-cased UPN), "Audit log" (one record per change, actor
// `system`, same transaction; D18 auth.signin.success), "Sign-in methods" D25
// (an Entra sign-in first binds a password user); threats T2, T8, T18, T26;
// contract R2 decision 11: one transaction, more than 100 items throws, and
// one retry after a condition failure.
const MAX_TRANSACTION_ITEMS = 100;
const SYSTEM = "system";
// Internal paging only: the cursor never leaves this module.
const CURSOR_SECRET = randomBytes(32).toString("hex");

const EMPTY_PLAN: SignInPlan = {
  affiliation: { op: "keep" },
  scopePuts: [],
  scopeDeletes: [],
  pendingDeletes: [],
  flags: { ambiguousMembership: false, groupsOverage: false },
};

type Planned = {
  items: TransactItem[];
  record: Omit<AuditRecord, "timestamp" | "requestId" | "category"> & {
    category?: AuditRecord["category"];
  };
};

async function readAll<T>(
  fetchPage: (cursor?: string) => Promise<AccessResult<Page<T>>>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor);
    if (!page.ok) throw new Error(`sign-in read failed: ${page.code}`);
    all.push(...page.value.items);
    cursor = page.value.cursor;
  } while (cursor);
  return all;
}

const options = (cursor?: string) => ({
  cursorSecret: CURSOR_SECRET,
  ...(cursor ? { cursor } : {}),
});

const affiliationSnapshot = (a: MemberAffiliation) => ({
  oid: a.oid,
  teamId: a.teamId,
  source: a.source,
  version: a.version,
});
const scopeSnapshot = (s: AdminScope) => ({
  oid: s.oid,
  scopeType: s.scopeType,
  scopeId: s.scopeId,
  source: s.source,
  version: s.version,
});

const pendingSk = (item: PendingItem): string =>
  item.kind === "affiliation"
    ? AFFILIATION_SK
    : adminScopeSk(item.scopeType, item.scopeId);

const versionGuard = (version: number) => ({
  ConditionExpression: "version = :v",
  ExpressionAttributeValues: { ":v": version },
});
const createGuard = { ConditionExpression: "attribute_not_exists(PK)" };

type Snapshot = {
  affiliation: MemberAffiliation | null;
  scopes: AdminScope[];
  flags: SsoFlags;
};

function buildChanges(
  identity: SignedInIdentity,
  plan: SignInPlan,
  current: Snapshot,
  now: Date,
): Planned[] {
  const table = getTableName();
  const nowIso = now.toISOString();
  const target = { type: "identity", id: identity.oid };
  const changes: Planned[] = [];
  // Access Control spec - "Delete a created team", No orphan (T-TD3): a bind on
  // a created team fails the transaction when the team is gone or `deleting`;
  // the retry re-plans without it. Stamps `lastAddedAt` with the sign-in time.
  const guarded = (teamId: string | null, items: TransactItem[]) =>
    teamId === null ? items : withLiveTeam(items, teamId, now).items;

  const op = plan.affiliation;
  if (op.op === "put") {
    const prev = current.affiliation;
    const value: MemberAffiliation = {
      oid: identity.oid,
      teamId: op.teamId,
      source: op.source,
      version: (prev?.version ?? 0) + 1,
      createdAt: prev?.createdAt ?? nowIso,
      updatedAt: nowIso,
      createdBy: SYSTEM,
    };
    changes.push({
      items: guarded(op.teamId, [
        {
          Put: {
            TableName: table,
            Item: {
              PK: identPk(identity.oid),
              SK: AFFILIATION_SK,
              gsi1pk: membersGsi1pk(op.teamId),
              gsi1sk: identPk(identity.oid),
              ...value,
            },
            ...(prev ? versionGuard(prev.version) : createGuard),
          },
        },
      ]),
      record: {
        actor: SYSTEM,
        action: op.source === "ui" ? "affiliation.bind" : "affiliation.sso.set",
        target,
        teamId: op.teamId,
        ...(prev ? { before: affiliationSnapshot(prev) } : {}),
        after: {
          ...affiliationSnapshot(value),
          ...(op.source === "ui" ? { boundFrom: op.boundFrom } : {}),
        },
        result: "success",
      },
    });
  } else if (op.op === "delete" && current.affiliation) {
    const prev = current.affiliation;
    changes.push({
      items: [
        {
          Delete: {
            TableName: table,
            Key: { PK: identPk(identity.oid), SK: AFFILIATION_SK },
            ...versionGuard(prev.version),
          },
        },
      ],
      record: {
        actor: SYSTEM,
        action: "affiliation.sso.remove",
        target,
        teamId: prev.teamId,
        before: affiliationSnapshot(prev),
        result: "success",
      },
    });
  }

  const scopeOf = (ref: ScopeRef) =>
    current.scopes.find(
      (s) => s.scopeType === ref.scopeType && s.scopeId === ref.scopeId,
    );
  const teamIdOf = (ref: ScopeRef) =>
    ref.scopeType === "team" ? { teamId: ref.scopeId } : {};

  for (const put of plan.scopePuts) {
    const prev = scopeOf(put);
    const value: AdminScope = {
      oid: identity.oid,
      scopeType: put.scopeType,
      scopeId: put.scopeId,
      source: put.source,
      version: (prev?.version ?? 0) + 1,
      createdAt: prev?.createdAt ?? nowIso,
      createdBy: SYSTEM,
    };
    changes.push({
      items: guarded(put.scopeType === "team" ? put.scopeId : null, [
        {
          Put: {
            TableName: table,
            Item: {
              PK: identPk(identity.oid),
              SK: adminScopeSk(put.scopeType, put.scopeId),
              gsi1pk: adminsGsi1pk(put.scopeType, put.scopeId),
              gsi1sk: identPk(identity.oid),
              ...value,
            },
            ...(prev ? versionGuard(prev.version) : createGuard),
          },
        },
      ]),
      record: {
        actor: SYSTEM,
        action: put.source === "ui" ? "adminscope.bind" : "adminscope.sso.add",
        target,
        ...teamIdOf(put),
        ...(prev ? { before: scopeSnapshot(prev) } : {}),
        after: {
          ...scopeSnapshot(value),
          ...(put.source === "ui" ? { boundFrom: put.boundFrom } : {}),
        },
        result: "success",
      },
    });
  }

  for (const ref of plan.scopeDeletes) {
    const prev = scopeOf(ref);
    if (!prev) continue;
    changes.push({
      items: [
        {
          Delete: {
            TableName: table,
            Key: {
              PK: identPk(identity.oid),
              SK: adminScopeSk(ref.scopeType, ref.scopeId),
            },
            ...versionGuard(prev.version),
          },
        },
      ],
      record: {
        actor: SYSTEM,
        action: "adminscope.sso.remove",
        target,
        ...teamIdOf(ref),
        before: scopeSnapshot(prev),
        result: "success",
      },
    });
  }

  for (const { item, reason } of plan.pendingDeletes) {
    const del: TransactItem = {
      Delete: {
        TableName: table,
        Key: { PK: pendingPk(item.emailOrUpn), SK: pendingSk(item) },
        ...versionGuard(item.version),
      },
    };
    // A bound item's deletion is part of its bind record.
    if (reason === "bound") {
      const owner = changes.find(
        (c) =>
          (item.kind === "affiliation" &&
            c.record.action === "affiliation.bind") ||
          (item.kind === "adminScope" &&
            c.record.action === "adminscope.bind" &&
            c.record.after?.scopeId === item.scopeId &&
            c.record.after.scopeType === item.scopeType),
      );
      if (owner) {
        owner.items.push(del);
        continue;
      }
    }
    changes.push({
      items: [del],
      record: {
        actor: SYSTEM,
        action: "pending.discard",
        target: { type: "pending", id: item.emailOrUpn },
        ...(item.kind === "affiliation"
          ? { teamId: item.teamId }
          : teamIdOf({ scopeType: item.scopeType, scopeId: item.scopeId })),
        before: {
          kind: item.kind,
          version: item.version,
          ...(item.kind === "affiliation"
            ? { teamId: item.teamId }
            : { scopeType: item.scopeType, scopeId: item.scopeId }),
        },
        result: "success",
      },
    });
  }

  const flags = plan.flags;
  if (
    flags.ambiguousMembership !== current.flags.ambiguousMembership ||
    flags.groupsOverage !== current.flags.groupsOverage
  ) {
    changes.push({
      items: [
        {
          Update: {
            TableName: table,
            Key: { PK: identPk(identity.oid), SK: "META" },
            UpdateExpression:
              "SET ambiguousMembership = :a, groupsOverage = :g",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeValues: {
              ":a": flags.ambiguousMembership,
              ":g": flags.groupsOverage,
            },
          },
        },
      ],
      record: {
        actor: SYSTEM,
        action: "identity.flags.update",
        target,
        before: { ...current.flags },
        after: { ...flags },
        result: "success",
      },
    });
  }
  return changes;
}

// A bind on a created team that is gone or marked `deleting` is left out of the
// plan (Access Control spec - Delete a created team, Behaviours of the guard):
// the sign-in completes, the invite stays, nothing is bound.
async function withoutDeadTeams(plan: SignInPlan): Promise<SignInPlan> {
  const ids = new Set<string>();
  if (plan.affiliation.op === "put") ids.add(plan.affiliation.teamId);
  for (const put of plan.scopePuts) {
    if (put.scopeType === "team") ids.add(put.scopeId);
  }
  const dead = new Set<string>();
  for (const id of ids) {
    if (!isReservedTeamId(id)) continue;
    const team = await getItem(appTeamPk(id), "META", {
      consistent: true,
    });
    if (team === null || team.deleting !== undefined) dead.add(id);
  }
  if (dead.size === 0) return plan;
  const deadAffiliation =
    plan.affiliation.op === "put" && dead.has(plan.affiliation.teamId);
  const deadScope = (r: ScopeRef) =>
    r.scopeType === "team" && dead.has(r.scopeId);
  return {
    ...plan,
    affiliation: deadAffiliation ? { op: "keep" } : plan.affiliation,
    scopePuts: plan.scopePuts.filter((p) => !deadScope(p)),
    pendingDeletes: plan.pendingDeletes.filter(({ item, reason }) => {
      if (reason !== "bound") return true;
      return item.kind === "affiliation"
        ? !dead.has(item.teamId)
        : !deadScope(item);
    }),
  };
}

function isConditionFailure(error: unknown): boolean {
  return (
    error instanceof TransactionCanceledException &&
    (error.CancellationReasons ?? []).some(
      (r) => r.Code === "ConditionalCheckFailed",
    )
  );
}

// Source: docs/specs/2026-11-10-access-control.md - "LiteLLM user sync",
// *Pending LiteLLM links* and *Match keys per sign-in mode* (SM2-SM5; S19;
// T-SY6, T-SM3, T-SM4): the link at sign-in comes from the pending link the
// sync wrote, read from DynamoDB; sign-in makes no LiteLLM call. The bind is
// one transaction (link, claim moved, placeholder deleted, one record with
// actor `system` and mode `sync`). Never overwrites another link. A sign-in
// never fails because of a pending link: a refusal leaves the placeholder
// and an unexpected error is recorded on the span.
async function linkFromPending(
  oid: string,
  keys: readonly string[],
  ctx: AuditContext,
): Promise<void> {
  try {
    for (const key of keys) {
      const pending = await getPendingLiteLLMLink(key);
      if (!pending) continue;
      const link = await getIdentityLink(oid);
      if (link?.litellmUserId) {
        await removePendingLiteLLMLink(
          {
            emailOrOid: pending.emailOrOid,
            version: pending.version,
            runId: ctx.requestId,
            keepClaim: link.litellmUserId === pending.litellmUserId,
          },
          ctx,
        );
        return;
      }
      const owner = await getLiteLLMUserOwner(pending.litellmUserId);
      if (owner !== null && owner !== pending.emailOrOid) return;
      await writeLiteLLMUserLink(
        {
          oid,
          version: link?.version ?? null,
          write: {
            kind: "set",
            litellmUserId: pending.litellmUserId,
            mode: "sync",
            matchedKey: key.startsWith(SSO_KEY_PREFIX) ? "oid" : "email",
          },
          pending: { key: pending.emailOrOid, version: pending.version },
        },
        ctx,
      );
      return;
    }
  } catch (error) {
    trace
      .getActiveSpan()
      ?.recordException(error instanceof Error ? error : String(error));
  }
}

// A password sign-in links from `PENDING#{email}` and binds no invite (SM8).
export async function applyPasswordSignInLink(input: {
  identity: { oid: string; email?: string | null };
  requestId: string;
  now: Date;
  sequence?: { next: number };
}): Promise<void> {
  const email = emailKeyOf(
    {
      oid: input.identity.oid,
      authMethod: "password",
      email: input.identity.email,
    },
    null,
  );
  if (!email) return;
  await linkFromPending(input.identity.oid, [email], {
    actor: SYSTEM,
    requestId: input.requestId,
    now: input.now,
    sequence: input.sequence ?? { next: 0 },
  });
}

export async function applySignInResolution(input: {
  identity: SignedInIdentity;
  groups: readonly string[];
  groupsOverage: boolean;
  expectedTid: string;
  requestId: string;
  now: Date;
  sequence?: { next: number };
}): Promise<SignInPlan> {
  const { identity, expectedTid, requestId, now } = input;
  const inTenant = identity.tid === expectedTid;
  const ctx: AuditContext = {
    actor: SYSTEM,
    requestId,
    now,
    sequence: input.sequence ?? { next: 0 },
  };

  if (inTenant) {
    // Fail closed: a binding failure fails the sign-in.
    await bindPasswordUserOnEntraSignIn(
      {
        oid: identity.oid,
        tid: identity.tid,
        ...(identity.upn ? { preferredUsername: identity.upn } : {}),
      },
      ctx,
    );
  }

  for (let attempt = 0; ; attempt += 1) {
    const [mappings, affiliation, scopes, pending, stored] = await Promise.all([
      inTenant
        ? readAll<GroupMapping>((c) => listGroupMappings(options(c)))
        : Promise.resolve([]),
      getAffiliation(identity.oid),
      readAll<AdminScope>((c) => listAdminScopes(identity.oid, options(c))),
      inTenant && identity.upn
        ? listPendingFor([normalizeEmail(identity.upn)])
        : Promise.resolve([]),
      getItem(identPk(identity.oid), "META"),
    ]);
    const current: Snapshot = {
      affiliation,
      scopes,
      flags: {
        ambiguousMembership: stored?.ambiguousMembership === true,
        groupsOverage: stored?.groupsOverage === true,
      },
    };

    const resolved = inTenant
      ? resolveSignIn({
          oid: identity.oid,
          tid: identity.tid,
          expectedTid,
          email: identity.email,
          upn: identity.upn,
          groups: input.groups,
          groupsOverage: input.groupsOverage,
          mappings,
          affiliation,
          adminScopes: scopes,
          pending,
        })
      : { ...EMPTY_PLAN, flags: current.flags };
    const plan = await withoutDeadTeams(resolved);

    const changes = buildChanges(identity, plan, current, now);
    const base = ctx.sequence.next;
    const records: AuditRecord[] = [
      ...changes.map((c) => c.record),
      {
        actor: identity.oid,
        action: "auth.signin.success" as const,
        target: { type: "identity", id: identity.oid },
        after: { method: identity.authMethod },
        result: "success" as const,
      },
    ].map((r) => ({
      ...r,
      category: auditCategory(r.action, r.result),
      timestamp: now.toISOString(),
      requestId,
    }));
    const items: TransactItem[] = [
      ...changes.flatMap((c) => c.items),
      ...records.map((r, i) => auditPutItem(r, base + i)),
    ];
    if (items.length > MAX_TRANSACTION_ITEMS) {
      throw new Error(
        `sign-in plan needs ${items.length} transaction items (limit ${MAX_TRANSACTION_ITEMS})`,
      );
    }

    try {
      await getDocumentClient().send(
        new TransactWriteCommand({ TransactItems: items }),
      );
    } catch (error) {
      if (attempt === 0 && isConditionFailure(error)) continue;
      throw error;
    }
    ctx.sequence.next = base + records.length;
    for (const record of records) await deliverAuditLine(record);
    if (inTenant) {
      const entra = { ...identity, authMethod: "entra" };
      const oidKey = entraIdOf(entra);
      const upnKey = emailKeyOf(entra, expectedTid);
      await linkFromPending(
        identity.oid,
        [
          ...(oidKey ? [ssoPendingKey(oidKey)] : []),
          ...(upnKey ? [upnKey] : []),
        ],
        ctx,
      );
    }
    return plan;
  }
}
