import { z } from "zod";

import type { IdentityRecord } from "../identity";
import { Iso8601Schema, UtcDaySchema } from "./primitives";

// Source: docs/specs/2026-11-10-access-control.md — "Data model additions",
// "Audit log"; contract R2 §2-§3.
export const AccessSourceSchema = z.enum(["sso", "ui"]);
export const ScopeTypeSchema = z.enum(["team", "department"]);

const IdSchema = z.string().min(1);
const VersionSchema = z.number().int().min(0);

export const MemberAffiliationSchema = z.object({
  oid: IdSchema,
  teamId: IdSchema,
  source: AccessSourceSchema,
  version: VersionSchema,
  createdAt: Iso8601Schema,
  updatedAt: Iso8601Schema,
  createdBy: IdSchema,
});

export const AdminScopeSchema = z.object({
  oid: IdSchema,
  scopeType: ScopeTypeSchema,
  scopeId: IdSchema,
  source: AccessSourceSchema,
  version: VersionSchema,
  createdAt: Iso8601Schema,
  createdBy: IdSchema,
});

// D37 (docs/specs/2026-11-10-access-control.md): list rows name the person; null when the
// identity is unknown. No other identity field leaves the route.
const PersonNameShape = {
  displayName: z.string().nullable(),
  email: z.string().nullable(),
};
// Unit AP1 (D-AP-7): `signedIn` is false while the identity has no
// `lastSignInAt`; the time itself never leaves the route (data minimisation).
export const MemberRowSchema = MemberAffiliationSchema.extend({
  ...PersonNameShape,
  signedIn: z.boolean().default(true),
});
export const AdminScopeRowSchema = AdminScopeSchema.extend(PersonNameShape);

// F10: GET /api/access/org-units, the account registry scoped to the caller.
export const OrgUnitsSchema = z.object({
  teams: z.array(
    z.object({ id: IdSchema, name: IdSchema, departmentId: IdSchema }),
  ),
  departments: z.array(z.object({ id: IdSchema, name: IdSchema })),
});

const pendingBase = {
  emailOrUpn: IdSchema,
  createdBy: IdSchema,
  createdAt: Iso8601Schema,
  version: VersionSchema,
};
export const PendingItemSchema = z.discriminatedUnion("kind", [
  z.object({
    ...pendingBase,
    kind: z.literal("affiliation"),
    teamId: IdSchema,
  }),
  z.object({
    ...pendingBase,
    kind: z.literal("adminScope"),
    scopeType: ScopeTypeSchema,
    scopeId: IdSchema,
  }),
]);

// POST .../pending/[key]/accept (Access Control spec - Accept a pending invite,
// unit INV1): the target is an oid from the server-computed candidates, never
// free text.
//
// Unit AP1 (Access Control - Approve without a sign-in, D-AP-4): the body is
// either `{ oid, reason? }` or `{ withoutSignIn: true, displayName?, reason? }`,
// never both. The server decides whether anybody matches the key; the client
// only asks. `displayName` has the bounds of the Add user dialog.
const AcceptReasonSchema = z.string().trim().max(280).optional();
export const AcceptInviteBodySchema = z.union([
  z.strictObject({
    oid: IdSchema.max(128),
    reason: AcceptReasonSchema,
  }),
  z.strictObject({
    withoutSignIn: z.literal(true),
    displayName: z.string().trim().min(1).max(200).optional(),
    reason: AcceptReasonSchema,
  }),
]);

// One candidate identity for an invite: the fields the dialog needs to compare
// the key with the person, nothing else. Unit INV2 (Access Control - Placing a
// person by hand): `exact` is true only for a UPN equal to the key or the
// identity linked to the LiteLLM user with that email; `signal` names why the
// row is a candidate, null for a directory-search row. The LiteLLM user id
// never leaves the server (threat R1).
export const InviteCandidateSignalSchema = z.enum([
  "upn",
  "guest-upn",
  "email",
  "litellm-link",
]);
export type InviteCandidateSignal = z.infer<typeof InviteCandidateSignalSchema>;

export const InviteCandidateIdentitySchema = z.strictObject({
  oid: IdSchema,
  displayName: z.string().nullable(),
  upn: z.string().nullable(),
  email: z.string().nullable(),
  // Unit AP2 (D-AP2-4): false on a person the app holds that never signed in;
  // omitted on every other candidate.
  signedIn: z.boolean().optional(),
});
export type InviteCandidateIdentity = z.infer<
  typeof InviteCandidateIdentitySchema
>;

export const InviteCandidateSchema = InviteCandidateIdentitySchema.extend({
  exact: z.boolean(),
  signal: InviteCandidateSignalSchema.nullable(),
});
export type InviteCandidate = z.infer<typeof InviteCandidateSchema>;

// Unit INV2: the state of a person's row, for callers who may write members;
// readers get neither the state nor the invite (T-IV5).
export const PersonStateSchema = z.enum(["signed-in", "invited"]);
export const PersonInviteSchema = z.object({
  teamId: IdSchema,
  key: IdSchema,
});
export type PersonInvite = z.infer<typeof PersonInviteSchema>;

// GET /api/access/stale (Access Control spec - Leaver, D2, D34): a pending
// item unbound for more than 30 days (`reason: "pending"`, `subject` the email
// or UPN) or bound access whose person has not signed in for 90 days
// (`reason: "inactive"`, `subject` the oid; names from the identity, D37).
export const StaleAccessRowSchema = z.object({
  reason: z.enum(["pending", "inactive"]),
  kind: z.enum(["affiliation", "adminScope", "roleGrant"]),
  subject: IdSchema,
  displayName: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  teamId: IdSchema.optional(),
  scopeType: ScopeTypeSchema.optional(),
  scopeId: IdSchema.optional(),
  role: z.string().min(1).optional(),
  since: Iso8601Schema,
});

// Rule 50.3 keeps role values in lib/auth, but shared schemas need the
// literals too (group-mapping.ts precedent; contract R2 decision 18).
export const GrantableRoleSchema = z.enum([
  "internal-admin",
  "internal-org-admin",
]);

export const RoleGrantSchema = z.object({
  oid: IdSchema,
  role: GrantableRoleSchema,
  reason: z.string().min(1),
  grantedBy: IdSchema,
  grantedAt: Iso8601Schema,
  version: VersionSchema,
});

export const TeamVisibilitySchema = z.object({
  teamId: IdSchema,
  teamLevel: z.enum(["visible", "hidden"]),
  userLevel: z.enum(["all", "own", "none"]),
  version: VersionSchema,
  updatedAt: Iso8601Schema,
});
export const DepartmentVisibilitySchema = z.object({
  departmentId: IdSchema,
  departmentLevel: z.enum(["visible", "hidden"]),
  maxUserLevel: z.enum(["all", "own", "none"]),
  version: VersionSchema,
  updatedAt: Iso8601Schema,
});

export const DEFAULT_TEAM_VISIBILITY: Pick<
  TeamVisibility,
  "teamLevel" | "userLevel"
> = { teamLevel: "visible", userLevel: "own" };
export const DEFAULT_DEPARTMENT_VISIBILITY: Pick<
  DepartmentVisibility,
  "departmentLevel" | "maxUserLevel"
> = { departmentLevel: "hidden", maxUserLevel: "own" };

const GLOBAL_ROLE_VALUES = [
  "internal-admin",
  "internal-org-admin",
  "internal-auditor",
  "internal-viewer",
] as const;

export const LocalUserSchema = z.object({
  email: z.email(),
  oid: IdSchema,
  tid: IdSchema,
  displayName: z.string().optional(),
  roles: z.array(z.enum(GLOBAL_ROLE_VALUES)).min(1),
  version: VersionSchema,
  createdAt: Iso8601Schema,
  updatedAt: Iso8601Schema,
});

// "no-sign-in" (unit AP1, D-AP-1): a person approved without a sign-in; the
// record holds no credential.
export const PasswordUserStatusSchema = z.enum([
  "enabled",
  "disabled",
  "sso-bound",
  "no-sign-in",
]);

// Read model of a password user (Access Control spec — Password users): never
// a hash, TOTP secret or setup token.
export const PasswordUserSchema = z.object({
  email: z.email(),
  oid: IdSchema,
  tid: z.literal("local"),
  displayName: z.string().min(1),
  status: PasswordUserStatusSchema,
  version: VersionSchema,
  sso: z.object({
    expectedUpn: z.string().min(1),
    expectedOid: IdSchema.optional(),
    tid: IdSchema.optional(),
    oid: IdSchema.optional(),
    boundAt: Iso8601Schema.optional(),
  }),
  setup: z.object({ expiresAt: Iso8601Schema }).optional(),
  ssoConflict: z.boolean().optional(),
});

export const PasswordUserListStatusSchema = z.enum([
  "enabled",
  "disabled",
  "pending-setup",
  "sso-bound",
  "no-sign-in",
]);

// One row of GET /api/password-users (Access Control spec - API routes
// (additions)): never a hash, TOTP secret, setup token or token hash.
export const PasswordUserListItemSchema = z.object({
  email: z.email(),
  displayName: z.string().min(1),
  status: PasswordUserListStatusSchema,
  totpEnrolled: z.boolean(),
  createdAt: Iso8601Schema,
  version: VersionSchema,
  // The identity created with the user (Access Control - Password users -
  // Identity at creation, T-UP10).
  oid: z.string().min(1).optional(),
});

// POST /api/password-users body; the email is lower-cased on write.
export const PasswordUserInputSchema = z.object({
  email: z.email().max(254),
  displayName: z.string().min(1).max(200),
  sso: z
    .object({
      expectedUpn: z.string().min(1).max(254).optional(),
      expectedOid: IdSchema.max(128).optional(),
    })
    .optional(),
});

export const IdentityLinkSchema = z
  .object({
    oid: IdSchema,
    usageIdentities: z.array(IdSchema),
    aliases: z.array(IdSchema),
    litellmUserId: z.string().min(1).optional(),
    version: VersionSchema,
    updatedAt: Iso8601Schema,
  })
  .refine(
    (v) => {
      const all = [...v.usageIdentities, ...v.aliases];
      return new Set(all).size === all.length;
    },
    { message: "keys must be unique across usageIdentities and aliases" },
  );

export const UsageKeyClaimSchema = z.object({ key: IdSchema, oid: IdSchema });

export const AUDIT_ACTIONS = [
  "auth.master.signin",
  "auth.master.failure",
  "auth.master.lockout",
  "auth.password.failure",
  "auth.password.lockout",
  "auth.signin.error",
  "role.grant",
  "role.revoke",
  "groupmap.create",
  "groupmap.update",
  "groupmap.delete",
  "affiliation.add",
  "affiliation.remove",
  "affiliation.move",
  "affiliation.bind",
  "affiliation.sso.set",
  "affiliation.sso.remove",
  "affiliation.invite.accept",
  "adminscope.grant",
  "adminscope.revoke",
  "adminscope.bind",
  "adminscope.sso.add",
  "adminscope.sso.remove",
  "pending.create",
  "pending.delete",
  "pending.discard",
  "visibility.update",
  "identity.link.update",
  "identity.litellm-link.set",
  "identity.litellm-link.remove",
  "identity.flags.update",
  "localuser.create",
  "localuser.update",
  "localuser.delete",
  "identity.bind.sso",
  "governance.passwordsignin.update",
  "account.create",
  "account.update",
  "account.deactivate",
  "governance.approval.update",
  "identity.map.update",
  "audit.view",
  "accessreview.export",
  "auth.signin.success",
  "auth.signout",
  "litellm.connection.update",
  "litellm.connection.test",
  "litellm.toggles.update",
  "litellm.toggles.reset",
  "litellm.teamlink.link",
  "litellm.teamlink.unlink",
  "litellm.audit.view",
  "litellm.member.add",
  "litellm.member.remove",
  "litellm.member.budget",
  "litellm.member.limits",
  "litellm.member.reset-spend",
  "litellm.member.reset-budget",
  "litellm.member.disable",
  "litellm.member.enable",
  "litellm.key.generate",
  "litellm.key.update",
  "litellm.key.block",
  "litellm.key.unblock",
  "litellm.key.delete",
  "litellm.key.rotate",
  "litellm.team.create",
  "litellm.user.create",
  "litellm.user.sync",
  "identity.litellm-pending.set",
  "identity.litellm-pending.remove",
  "litellm.user.reset-spend",
  "litellm.team.budget",
  "litellm.team.limits",
  "litellm.team.models",
  "litellm.gateway.update",
  "appteam.create",
  "appteam.update",
  "appteam.delete",
  "budgetreset.request.create",
  "budgetreset.request.approve",
  "budgetreset.request.deny",
  "finance.statement.download",
  "litellm.keyrequest.create",
  "litellm.keyrequest.approve",
  "litellm.keyrequest.reject",
  "litellm.keyrequest.reveal",
] as const;
export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export type AuditAction = z.infer<typeof AuditActionSchema>;

const SnapshotValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.strictObject({ type: z.string(), id: z.string() }),
]);
export const AuditSnapshotSchema = z.record(z.string(), SnapshotValueSchema);
export type AuditSnapshot = z.infer<typeof AuditSnapshotSchema>;

const AuditRecordBaseSchema = z.object({
  actor: IdSchema,
  action: AuditActionSchema,
  category: z.enum(["security", "change"]),
  target: z.object({ type: z.string(), id: z.string() }).optional(),
  teamId: z.string().optional(),
  before: AuditSnapshotSchema.optional(),
  after: AuditSnapshotSchema.optional(),
  result: z.enum(["success", "failed", "denied"]),
  code: z
    .enum([
      "FORBIDDEN",
      "NOT_FOUND",
      "PRIVILEGED_TARGET",
      "CONFIG_FILE_LOCKED",
      "CONFLICT",
      "ALREADY_AFFILIATED",
      "BAD_REQUEST",
    ])
    .optional(),
  route: z.object({ method: z.string(), pattern: z.string() }).optional(),
  // Unit AP2 (D-AP2-4): why a refused approve was refused; no address in it.
  reason: z
    .enum([
      "invite-changed",
      "now-matches",
      "upn-reserved",
      "usage-key-claimed",
      "sso-bound-other-address",
      "replay",
    ])
    .optional(),
  timestamp: Iso8601Schema,
  requestId: IdSchema,
});

// A denied attempt omits the target when the caller has no validated id and
// always carries the refusal code (D17).
const auditInvariants = (v: {
  result: string;
  target?: unknown;
  code?: unknown;
}): boolean =>
  v.result === "denied" ? v.code !== undefined : v.target !== undefined;
const INVARIANTS = {
  message:
    "target is required unless the result is denied; code is required when it is",
  path: ["target"],
};

export const AuditRecordSchema = AuditRecordBaseSchema.refine(
  auditInvariants,
  INVARIANTS,
);

export const AuditItemSchema = AuditRecordBaseSchema.extend({
  PK: IdSchema,
  SK: IdSchema,
  expiresAt: z.number().int(),
}).refine(auditInvariants, INVARIANTS);

const SECURITY_ACTIONS: ReadonlySet<AuditAction> = new Set([
  "auth.master.signin",
  "auth.master.failure",
  "auth.master.lockout",
  "auth.signin.error",
  // SV-D2 (Access Control - T23): password sign-in failures are security events.
  "auth.password.failure",
  "auth.password.lockout",
  "role.grant",
  "role.revoke",
]);

export function auditCategory(
  action: AuditAction,
  result?: "success" | "failed" | "denied",
): "security" | "change" {
  if (result === "denied") return "security";
  return SECURITY_ACTIONS.has(action) ? "security" : "change";
}

// T17: only these keys may reach a stored before/after snapshot.
const SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  "personCreated",
  "identityRestored",
  "displayName",
  "oid",
  "teamId",
  "fromTeamId",
  "toTeamId",
  "scopeType",
  "scopeId",
  "source",
  "role",
  "scopedRole",
  "groupId",
  "target",
  "version",
  "teamLevel",
  "userLevel",
  "departmentLevel",
  "maxUserLevel",
  "kind",
  "boundFrom",
  "ambiguousMembership",
  "groupsOverage",
  "removedAdminScope",
  "emailOrUpn",
  "roles",
  "usageIdentities",
  "aliases",
  "accountId",
  "active",
  "method",
  "baseUrl",
  "litellmTeamId",
  "litellmUserId",
  "mode",
  "reason",
  "maxBudgetInTeam",
  "rpmLimit",
  "tpmLimit",
  "spend",
  "budgetId",
  "tokenIds",
  "keyRequestMaxExpiryDays",
  "keyAlias",
  "name",
  "departmentId",
  "departmentName",
  "departmentCreated",
  "models",
  "maxBudget",
  "budgetDuration",
  "softBudget",
  "maxParallelRequests",
  "duration",
  "modelRpmLimit",
  "modelTpmLimit",
  "teamMemberRpmLimit",
  "teamMemberTpmLimit",
  "teamAlias",
  "toggles",
  "rules",
  "principals",
  "accountIds",
  "runId",
  "trigger",
  "truncated",
  "planHash",
  "skipped",
  "matchedKey",
  "counts",
  "month",
  "scope",
  "rowCount",
]);

export function sanitizeAuditSnapshot(
  value: unknown,
): AuditSnapshot | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const out: AuditSnapshot = {};
  for (const [key, v] of Object.entries(value)) {
    if (!SNAPSHOT_KEYS.has(key)) continue;
    const parsed = SnapshotValueSchema.safeParse(v);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

// Access Control spec - "Visibility and inheritance" (organisation cap): who,
// when and the works-council / data-protection reference (GOVERNANCE/PER_USER).
export const PerUserApprovalSchema = z.object({
  approvedBy: IdSchema,
  approvedAt: Iso8601Schema,
  reference: z.string().min(1),
  version: VersionSchema,
});

export function isAdminScopeSuspended(
  scope: AdminScope,
  identity: Pick<IdentityRecord, "groupsOverage">,
): boolean {
  return scope.source === "sso" && identity.groupsOverage === true;
}

export type PerUserApproval = z.infer<typeof PerUserApprovalSchema>;
export type AccessSource = z.infer<typeof AccessSourceSchema>;
export type MemberAffiliation = z.infer<typeof MemberAffiliationSchema>;
export type AdminScope = z.infer<typeof AdminScopeSchema>;
export type MemberRow = z.infer<typeof MemberRowSchema>;
export type AdminScopeRow = z.infer<typeof AdminScopeRowSchema>;
export type OrgUnits = z.infer<typeof OrgUnitsSchema>;
export type PendingItem = z.infer<typeof PendingItemSchema>;
export type StaleAccessRow = z.infer<typeof StaleAccessRowSchema>;
export type GrantableRole = z.infer<typeof GrantableRoleSchema>;
export type RoleGrant = z.infer<typeof RoleGrantSchema>;
export type TeamVisibility = z.infer<typeof TeamVisibilitySchema>;
export type DepartmentVisibility = z.infer<typeof DepartmentVisibilitySchema>;
export type PasswordUser = z.infer<typeof PasswordUserSchema>;
export type PasswordUserListItem = z.infer<typeof PasswordUserListItemSchema>;
export type PasswordUserInput = z.infer<typeof PasswordUserInputSchema>;
export type LocalUser = z.infer<typeof LocalUserSchema>;
export type IdentityLink = z.infer<typeof IdentityLinkSchema>;
export type UsageKeyClaim = z.infer<typeof UsageKeyClaimSchema>;
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

// Unit US2 (docs/specs/2026-11-10-access-control.md - "API routes (additions)",
// `GET /api/identities/[oid]`; Design System - "The user page", D-US6, D-US11,
// D-US12). One person for the user page. The optional blocks are absent, not
// empty, for a caller who may not read them. Versions are the ones the existing
// write routes need (`0` = none). A role grant carries no reason; no credential,
// lockout state, setup token or tenant id is part of this shape (T-US1).
export const IdentityDetailSchema = z.object({
  oid: IdSchema,
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  upn: z.string().nullable(),
  authMethod: z.enum(["entra", "master", "local", "password"]),
  createdAt: Iso8601Schema.nullable(),
  lastSignInAt: Iso8601Schema.nullable(),
  memberTeamId: IdSchema.nullable(),
  memberVersion: VersionSchema,
  leadScopes: z.array(
    z.object({
      scopeType: ScopeTypeSchema,
      scopeId: IdSchema,
      version: VersionSchema,
    }),
  ),
  litellm: z.discriminatedUnion("state", [
    z.object({ state: z.literal("linked"), litellmUserId: IdSchema }),
    // UP1 (D-R3-13): a suggestion, sent only to a caller who may link.
    z.object({
      state: z.literal("match"),
      litellmUserId: IdSchema,
      email: z.string().min(1),
    }),
    z.object({ state: z.literal("none") }),
  ]),
  linkVersion: VersionSchema,
  usageIdentities: z.array(IdSchema).optional(),
  aliases: z.array(IdSchema).optional(),
  roleGrants: z
    .array(
      z.object({
        role: GrantableRoleSchema,
        grantedAt: Iso8601Schema,
        version: VersionSchema,
      }),
    )
    .optional(),
  sso: z
    .object({
      expectedUpn: IdSchema,
      expectedOid: IdSchema.optional(),
      boundAt: Iso8601Schema.optional(),
    })
    .optional(),
  passwordUserVersion: VersionSchema.optional(),
  state: PersonStateSchema.optional(),
  invites: z.array(PersonInviteSchema).optional(),
  allowed: z.object({
    editDisplayName: z.boolean(),
    linkLiteLLM: z.boolean(),
    unlinkLiteLLM: z.boolean(),
    resetSpend: z.boolean(),
    changeMembership: z.boolean(),
    changeLead: z.boolean(),
    editRoles: z.boolean(),
    editUsageIdentities: z.boolean(),
  }),
});
export type IdentityDetail = z.infer<typeof IdentityDetailSchema>;

// Unit AD1 (docs/specs/2026-11-10-access-control.md - "Audit log" -> "Range,
// pages and search"; T-AD1, T-AD2, T-R4-4). The audit view never carries the
// `before` / `after` snapshots; the object schema strips them on read.
export const AUDIT_VIEW_PAGE_SIZE = 50;
export const AUDIT_VIEW_MAX_DAYS = 31;
export const AUDIT_VIEW_SCAN_LIMIT = 2000;

export const AuditViewRecordSchema = AuditRecordBaseSchema.omit({
  before: true,
  after: true,
}).refine(auditInvariants, INVARIANTS);
export type AuditViewRecord = z.infer<typeof AuditViewRecordSchema>;

// The dates are optional here (both default to today, UTC, in the route) and
// are range-checked there with DateRangeQuerySchema.
export const AuditViewQuerySchema = z.object({
  dateFrom: UtcDaySchema.optional(),
  dateTo: UtcDaySchema.optional(),
  dir: z.enum(["asc", "desc"]).default("desc"),
  q: z.string().trim().min(2).max(100).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
export type AuditViewQuery = z.infer<typeof AuditViewQuerySchema>;

export const AuditViewPageSchema = z.object({
  items: z.array(AuditViewRecordSchema),
  cursor: z.string().optional(),
  searchedTo: UtcDaySchema.optional(),
});
export type AuditViewPage = z.infer<typeof AuditViewPageSchema>;
