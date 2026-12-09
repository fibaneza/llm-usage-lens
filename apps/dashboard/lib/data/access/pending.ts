import "server-only";

import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  GSI1_NAME,
  IdentityRecordSchema,
  PendingItemSchema,
} from "@llm-usage-lens/shared";
import type {
  AuditRecord,
  IdentityRecord,
  InviteCandidateIdentity,
  MemberAffiliation,
  PendingItem,
} from "@llm-usage-lens/shared";

import { getDocumentClient, getTableName } from "@/lib/dynamodb";

import type { TransactItem } from "./audit";

import { affiliationItem, affiliationSnapshot } from "./affiliations";
import {
  AFFILIATION_SK,
  IDENTS_GSI1PK,
  META_SK,
  PENDING_LITELLMLINK_SK,
  adminScopeSk,
  adminsGsi1pk,
  identPk,
  OWNER_SK,
  localUserPk,
  membersGsi1pk,
  pendingPk,
  ssoExpectPk,
  usageKeyPk,
} from "./keys";
import { identityPut, noSignInPersonItems } from "./password-user-items";
import type { AccessResult, AuditContext } from "./result";
import { configuredTenant } from "./sso-binding";
import { batchGetItems, commitAudited, getItem } from "./store";
import { withLiveTeam } from "./team-guard";

// Source: docs/specs/2026-11-10-access-control.md — "Membership, admin scopes
// and lifecycle" (Joiner: pre-staged items by email/UPN); contract R2 §2, §4.
// Emails are lower-cased by the key builder and on the stored item.
type NewPendingItem =
  | { kind: "affiliation"; emailOrUpn: string; teamId: string }
  | {
      kind: "adminScope";
      emailOrUpn: string;
      scopeType: "team" | "department";
      scopeId: string;
    };

const sortKey = (item: NewPendingItem | PendingItem): string =>
  item.kind === "affiliation"
    ? AFFILIATION_SK
    : adminScopeSk(item.scopeType, item.scopeId);

const gsi1pk = (item: NewPendingItem | PendingItem): string =>
  item.kind === "affiliation"
    ? membersGsi1pk(item.teamId)
    : adminsGsi1pk(item.scopeType, item.scopeId);

const snapshot = (item: PendingItem) => ({
  kind: item.kind,
  version: item.version,
  ...(item.kind === "affiliation"
    ? { teamId: item.teamId }
    : { scopeType: item.scopeType, scopeId: item.scopeId }),
});

const auditTarget = (item: PendingItem) => ({
  target: { type: "pending", id: item.emailOrUpn },
  ...(item.kind === "affiliation"
    ? { teamId: item.teamId }
    : item.scopeType === "team"
      ? { teamId: item.scopeId }
      : {}),
});

export async function createPendingItem(
  input: NewPendingItem,
  ctx: AuditContext,
): Promise<AccessResult<PendingItem>> {
  const value: PendingItem = {
    ...input,
    emailOrUpn: input.emailOrUpn.toLowerCase(),
    createdBy: ctx.actor,
    createdAt: ctx.now.toISOString(),
    version: 1,
  };
  const guarded = withLiveTeam(
    [
      {
        Put: {
          TableName: getTableName(),
          Item: {
            PK: pendingPk(value.emailOrUpn),
            SK: sortKey(value),
            gsi1pk: gsi1pk(value),
            gsi1sk: pendingPk(value.emailOrUpn),
            ...value,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
    value.kind === "affiliation"
      ? value.teamId
      : value.scopeType === "team"
        ? value.scopeId
        : "",
    ctx.now,
    { 0: value.kind === "affiliation" ? "ALREADY_INVITED" : "CONFLICT" },
  );
  const result = await commitAudited({
    items: guarded.items,
    retryOnConflict: true,
    audit: {
      action: "pending.create",
      ...auditTarget(value),
      after: snapshot(value),
    },
    ctx,
    conflictCodes: guarded.conflictCodes,
  });
  return result.ok ? { ok: true, value } : result;
}

export async function deletePendingItem(
  input: { item: PendingItem; version: number },
  ctx: AuditContext,
): Promise<AccessResult<void>> {
  const Key = {
    PK: pendingPk(input.item.emailOrUpn),
    SK: sortKey(input.item),
  };
  const stored = await getItem(Key.PK, Key.SK);
  if (!stored) return { ok: false, code: "NOT_FOUND" };
  const current = PendingItemSchema.parse(stored);
  if (current.version !== input.version) return { ok: false, code: "CONFLICT" };
  const result = await commitAudited({
    items: [
      {
        Delete: {
          TableName: getTableName(),
          Key,
          ConditionExpression: "version = :v",
          ExpressionAttributeValues: { ":v": input.version },
        },
      },
    ],
    audit: {
      action: "pending.delete",
      ...auditTarget(current),
      before: snapshot(current),
    },
    ctx,
  });
  return result.ok ? { ok: true, value: undefined } : result;
}

// Bounded by the number of pending items one person can hold (a handful), so
// each partition is read to the end here rather than handed out as a cursor.
export async function listPendingFor(
  emailsOrUpns: readonly string[],
): Promise<PendingItem[]> {
  const unique = [...new Set(emailsOrUpns.map((e) => pendingPk(e)))];
  const found: PendingItem[] = [];
  for (const pk of unique) {
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await getDocumentClient().send(
        new QueryCommand({
          TableName: getTableName(),
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": pk },
          ExclusiveStartKey: startKey,
        }),
      );
      for (const item of page.Items ?? []) {
        // A PendingLiteLLMLink shares this partition (Access Control - Data
        // model additions); it is not a pending member or admin item.
        if (item.SK === PENDING_LITELLMLINK_SK) continue;
        found.push(PendingItemSchema.parse(item));
      }
      startKey = page.LastEvaluatedKey;
    } while (startKey);
  }
  return found;
}

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)". One transaction: the pending member item goes (on its version
// and team), the UI-sourced affiliation is written only if the target has
// none, and the audit record commits with them. An SSO-sourced affiliation is
// read first so it answers MANAGED_BY_SSO rather than ALREADY_AFFILIATED.
//
// Unit AP1 ("Approve without a sign-in", D-AP-6): with `withoutSignIn` the
// same transaction also writes the person (user record, UPN reservation,
// identity, usage-key check) under a new `local:` id, with one accept record
// carrying `personCreated: true`. Then the link step of "Identity at creation"
// runs; it never fails the approve.
type AcceptInput = {
  emailOrUpn: string;
  teamId: string;
  version: number;
  reason?: string | undefined;
} & (
  | { oid: string }
  | { withoutSignIn: true; displayName?: string | undefined }
);

export async function acceptPendingInvite(
  input: AcceptInput,
  ctx: AuditContext,
): Promise<AccessResult<MemberAffiliation>> {
  const key = input.emailOrUpn.toLowerCase();
  const person = "withoutSignIn" in input;
  let restored = false;
  let target: { oid: string; items: TransactItem[] };
  if ("withoutSignIn" in input) {
    target = noSignInPersonItems(
      { email: key, displayName: input.displayName ?? key },
      ctx.now,
    );
  } else {
    target = { oid: input.oid, items: [] };
    // Unit AP2 (D-AP2-1, D-AP2-2): the chosen oid is the user record's own and
    // its identity record is missing: the same transaction writes it, under
    // the condition that it does not exist. Nothing else of the person changes.
    const held = await findHeldPerson(key);
    if (held && held.oid === input.oid) {
      restored = true;
      target = {
        oid: input.oid,
        items: [
          identityPut(
            held.oid,
            key,
            held.displayName ?? key,
            ctx.now.toISOString(),
          ),
        ],
      };
    }
  }
  const oid = target.oid;
  if (!person) {
    const existing = await getItem(identPk(oid), AFFILIATION_SK);
    if (existing?.source === "sso") {
      return { ok: false, code: "MANAGED_BY_SSO" };
    }
  }
  const now = ctx.now.toISOString();
  const value: MemberAffiliation = {
    oid,
    teamId: input.teamId,
    source: "ui",
    version: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: ctx.actor,
  };
  const guarded = withLiveTeam(
    [
      {
        Delete: {
          TableName: getTableName(),
          Key: { PK: pendingPk(key), SK: AFFILIATION_SK },
          ConditionExpression: "version = :v AND teamId = :t",
          ExpressionAttributeValues: {
            ":v": input.version,
            ":t": input.teamId,
          },
        },
      },
      ...target.items,
      {
        Put: {
          TableName: getTableName(),
          Item: affiliationItem(value),
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
    input.teamId,
    ctx.now,
    person ? {} : { [1 + target.items.length]: "ALREADY_AFFILIATED" },
  );
  const result = await commitAudited({
    items: guarded.items,
    retryOnConflict: true,
    audit: {
      action: "affiliation.invite.accept",
      target: { type: "identity", id: oid },
      teamId: input.teamId,
      after: {
        ...affiliationSnapshot(value),
        emailOrUpn: key,
        ...(person ? { personCreated: true } : {}),
        ...(restored ? { identityRestored: true } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
    },
    ctx,
    conflictCodes: guarded.conflictCodes,
  });
  if (!result.ok) return result;
  return { ok: true, value };
}

// Unit AP2 (D-AP2-3, D-AP2-4): the case of a refused accept, found by reading
// the records again after the transaction was refused - never from the failed
// index alone. Names nobody: the reason is a fixed word.
export type ApproveRefusal = NonNullable<AuditRecord["reason"]>;

export async function classifyApproveRefusal(input: {
  key: string;
  teamId: string;
  version: number;
  oid: string | null;
}): Promise<ApproveRefusal> {
  const key = input.key.toLowerCase();
  const invite = (await listPendingFor([key])).find(
    (item) => item.kind === "affiliation" && item.teamId === input.teamId,
  );
  const inTeam =
    input.oid !== null
      ? (await getItem(identPk(input.oid), AFFILIATION_SK))?.teamId ===
        input.teamId
      : (await findKeyMatches(key)).some((m) => m.teamId === input.teamId);
  if (!invite) return inTeam ? "replay" : "invite-changed";
  if (invite.version !== input.version) return "invite-changed";
  if (input.oid !== null) return inTeam ? "replay" : "invite-changed";
  const user = await findLocalUserRef(key);
  if (user) {
    return user.status === "sso-bound"
      ? "sso-bound-other-address"
      : "now-matches";
  }
  if ((await findKeyMatches(key)).length > 0) return "now-matches";
  if (await getItem(ssoExpectPk("UPN", key), OWNER_SK)) return "upn-reserved";
  if (await getItem(usageKeyPk(key), OWNER_SK)) return "usage-key-claimed";
  return "invite-changed";
}

const MAX_CANDIDATES = 10;

const toCandidate = (identity: IdentityRecord): InviteCandidateIdentity => ({
  oid: identity.oid,
  displayName: identity.displayName ?? null,
  upn: identity.upn ?? null,
  email: identity.email ?? null,
});

// A guest UPN writes the address with "_" for "@": jane@example.com is
// jane_example.com#EXT#@tenant.onmicrosoft.com.
export function guestUpnPrefix(key: string): string | null {
  const at = key.lastIndexOf("@");
  if (at < 1) return null;
  return `${key.slice(0, at)}_${key.slice(at + 1)}#ext#@`;
}

// The user record under the key that a `local:` identity is judged by.
export type LocalUserRef = {
  oid: string;
  status: string;
  displayName: string | null;
};

const isLocalIdentity = (identity: IdentityRecord): boolean =>
  identity.tid === "local" && identity.oid.startsWith("local:");

// The user record keyed by the sign-in email (the invite key), read per
// request; null when there is none.
export async function findLocalUserRef(
  key: string,
): Promise<LocalUserRef | null> {
  const item = await getItem(localUserPk(key), META_SK);
  if (!item || typeof item.oid !== "string") return null;
  return {
    oid: item.oid,
    status: String(item.status),
    displayName:
      typeof item.displayName === "string" && item.displayName !== ""
        ? item.displayName
        : null,
  };
}

// Unit AP2 (D-AP2-1): the one predicate for "the app already holds this
// person": a user record keyed by the key, not `sso-bound`, whose identity
// record is missing. The identity scan lists the others (D-AP-3).
export async function findHeldPerson(
  key: string,
): Promise<{ oid: string; displayName: string | null } | null> {
  const user = await findLocalUserRef(key);
  if (!user || user.status === "sso-bound") return null;
  if (await getItem(identPk(user.oid), META_SK)) return null;
  return { oid: user.oid, displayName: user.displayName };
}

// Access Control - "Accept a pending invite", D-TM2d, and "Approve without a
// sign-in" D-AP-3: the one predicate for "may this identity be bound to the
// invite" - a person (never the master user) who is either an Entra identity
// of the invite's tenant named by the key, or a `local:` password identity
// (never a dev login) whose user record, keyed by the sign-in email equal to
// the key, is not `sso-bound`. With no tenant only the second kind qualifies.
// No token claim takes part for a `local:` identity. Candidates and the accept
// route share it.
export function isBindableIdentity(
  identity: IdentityRecord,
  inviteKey: string,
  tenant: string | null,
  localUser: LocalUserRef | null = null,
): boolean {
  if (identity.authMethod === "master") return false;
  if (isLocalIdentity(identity)) {
    return (
      identity.authMethod === "password" &&
      localUser !== null &&
      localUser.oid === identity.oid &&
      localUser.status !== "sso-bound"
    );
  }
  return (
    tenant !== null &&
    identity.tid.toLowerCase() === tenant.toLowerCase() &&
    keyMatcher(inviteKey)(identity)
  );
}

export async function hasMemberTeam(oid: string): Promise<boolean> {
  return (await getItem(identPk(oid), AFFILIATION_SK)) !== null;
}

// Reads the identity directory page by page (every page; Rule 20.6) and hands
// each identity the bindable predicate accepts to `visit`, which returns true
// to stop. Read per request, never cached (Rule 60.10).
async function visitBindablePages(
  key: string,
  visitPage: (identities: IdentityRecord[]) => Promise<boolean>,
): Promise<void> {
  const tenant = configuredTenant() ?? null;
  const localUser = await findLocalUserRef(key);
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk AND begins_with(gsi1sk, :sk)",
        ExpressionAttributeValues: { ":pk": IDENTS_GSI1PK, ":sk": "IDENT#" },
        ExclusiveStartKey: startKey,
      }),
    );
    const bindable = (page.Items ?? [])
      .map((item) => IdentityRecordSchema.parse(item))
      .filter((identity) =>
        isBindableIdentity(identity, key, tenant, localUser),
      );
    if (bindable.length > 0 && (await visitPage(bindable))) return;
    startKey = page.LastEvaluatedKey;
  } while (startKey);
}

async function visitBindable(
  key: string,
  visit: (identity: IdentityRecord) => Promise<boolean>,
): Promise<void> {
  await visitBindablePages(key, async (identities) => {
    for (const identity of identities) {
      if (await visit(identity)) return true;
    }
    return false;
  });
}

// The first MAX_CANDIDATES bindable identities that have no member team.
async function collectCandidates(
  key: string,
): Promise<InviteCandidateIdentity[]> {
  const found: InviteCandidateIdentity[] = [];
  // One BatchGetItem per page of bindable identities, not a read per
  // candidate (T-PF1-4).
  await visitBindablePages(key, async (identities) => {
    const affiliated = new Set(
      (
        await batchGetItems(
          identities.map((identity) => ({
            PK: identPk(identity.oid),
            SK: AFFILIATION_SK,
          })),
        )
      ).map((item) => String(item.PK)),
    );
    for (const identity of identities) {
      if (affiliated.has(identPk(identity.oid))) continue;
      found.push(toCandidate(identity));
      if (found.length === MAX_CANDIDATES) return true;
    }
    return false;
  });
  const held = await findHeldPerson(key);
  if (
    held &&
    found.length < MAX_CANDIDATES &&
    !(await hasMemberTeam(held.oid))
  ) {
    found.push({
      oid: held.oid,
      displayName: held.displayName,
      upn: null,
      email: key,
      signedIn: false,
    });
  }
  return found;
}

// Unit AP1 (D-AP-4, T-AP-T1): every identity the key names under the bindable
// predicate, with its member team (null when none). The accept route reads this
// again per request: the client never decides that nobody matches.
export async function findKeyMatches(
  emailOrUpn: string,
): Promise<{ oid: string; teamId: string | null }[]> {
  const matches: { oid: string; teamId: string | null }[] = [];
  await visitBindable(emailOrUpn.toLowerCase(), async (identity) => {
    const affiliation = await getItem(identPk(identity.oid), AFFILIATION_SK);
    matches.push({
      oid: identity.oid,
      teamId:
        affiliation && typeof affiliation.teamId === "string"
          ? affiliation.teamId
          : null,
    });
    return false;
  });
  const held = await findHeldPerson(emailOrUpn.toLowerCase());
  if (held) {
    const affiliation = await getItem(identPk(held.oid), AFFILIATION_SK);
    matches.push({
      oid: held.oid,
      teamId:
        affiliation && typeof affiliation.teamId === "string"
          ? affiliation.teamId
          : null,
    });
  }
  return matches;
}

function keyMatcher(emailOrUpn: string) {
  const key = emailOrUpn.toLowerCase();
  const guest = guestUpnPrefix(key);
  return (identity: IdentityRecord): boolean => {
    const upn = identity.upn?.toLowerCase();
    return (
      upn === key ||
      (guest !== null && upn !== undefined && upn.startsWith(guest)) ||
      identity.email?.toLowerCase() === key
    );
  };
}

export function listInviteCandidates(
  emailOrUpn: string,
): Promise<InviteCandidateIdentity[]> {
  return collectCandidates(emailOrUpn.toLowerCase());
}

// Source: Access Control - "Invites in the member list" (T-TM4): the member
// team of an identity whose email or UPN is the key; null when nobody who
// matches belongs to a team. Read per request.
export async function findMemberTeamOfKey(
  emailOrUpn: string,
): Promise<string | null> {
  const key = emailOrUpn.toLowerCase();
  const tenant = configuredTenant() ?? null;
  const matches = keyMatcher(key);
  const localUser = await findLocalUserRef(key);
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await getDocumentClient().send(
      new QueryCommand({
        TableName: getTableName(),
        IndexName: GSI1_NAME,
        KeyConditionExpression: "gsi1pk = :pk AND begins_with(gsi1sk, :sk)",
        ExpressionAttributeValues: { ":pk": IDENTS_GSI1PK, ":sk": "IDENT#" },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const identity = IdentityRecordSchema.parse(item);
      // D-TM2a: a blocking check fails toward blocking, so with no tenant only the master is skipped.
      const eligible = tenant
        ? isBindableIdentity(identity, key, tenant, localUser)
        : identity.authMethod !== "master" &&
          (matches(identity) ||
            isBindableIdentity(identity, key, null, localUser));
      if (!eligible) continue;
      const affiliation = await getItem(identPk(identity.oid), AFFILIATION_SK);
      if (affiliation && typeof affiliation.teamId === "string") {
        return affiliation.teamId;
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return null;
}

// The identity record of an oid named by an accept request; null when there
// is none. The bindable predicate then judges it (tenant, key, local user).
export async function findInviteTarget(
  oid: string,
): Promise<IdentityRecord | null> {
  const item = await getItem(identPk(oid), META_SK);
  return item ? IdentityRecordSchema.parse(item) : null;
}
