import { z } from "zod";

import { BudgetResetReasonSchema } from "./free-text-reason";
import { Iso8601Schema } from "./primitives";

// Source: docs/specs/2026-11-10-litellm.md — "Key requests (L7)" (flow 1-9,
// states, audit), "Data model additions" (KeyRequest), "L7 parameters";
// mirrors the M4 budget-reset request schemas. A key value is never part of a
// stored item, a list view or an audit record: only `KeyRevealResponseSchema`
// carries it, once (LT39).

export const KEY_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "revealing",
  "revealed",
] as const;
export const KeyRequestStatusSchema = z.enum(KEY_REQUEST_STATUSES);
export type KeyRequestStatus = z.infer<typeof KeyRequestStatusSchema>;

// L7 parameters (2026-12-01).
export const KEY_REQUEST_EXPIRY_MS = 7 * 86_400_000;
export const KEY_REQUEST_REVEAL_WINDOW_MS = 7 * 86_400_000;
export const KEY_REQUEST_MAX_OPEN = 3;
export const KEY_REQUEST_DEFAULT_MAX_EXPIRY_DAYS = 90;
export const KEY_REQUEST_MAX_EXPIRY_DAYS_CAP = 365;

// The Admin-set ceiling on `expiryDays` (spec: 1-365, default 90).
export const KeyRequestMaxExpiryDaysSchema = z
  .number()
  .int()
  .min(1)
  .max(KEY_REQUEST_MAX_EXPIRY_DAYS_CAP);

// Same shapes as lib/litellm/operations.ts (Models, Budget, Limit, Duration,
// KeyAlias); wildcard model names are refused by the gateway (LT4).
const ModelNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/);
const KeyRequestModelsSchema = z.array(ModelNameSchema).min(1).max(200);
const KeyRequestBudgetSchema = z.number().finite().min(0);
const KeyRequestBudgetDurationSchema = z
  .string()
  .regex(/^\d{1,4}(s|m|h|d|w|mo)$/);
const KeyRequestLimitSchema = z.number().int().min(0);
const KeyRequestAliasSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x20-\x7e]+$/);

const RequestedSettings = {
  models: KeyRequestModelsSchema,
  maxBudget: KeyRequestBudgetSchema.optional(),
  budgetDuration: KeyRequestBudgetDurationSchema.optional(),
  rpmLimit: KeyRequestLimitSchema.optional(),
  tpmLimit: KeyRequestLimitSchema.optional(),
  expiryDays: z.number().int().min(1).max(KEY_REQUEST_MAX_EXPIRY_DAYS_CAP),
  alias: KeyRequestAliasSchema.optional(),
  reason: BudgetResetReasonSchema.optional(),
};

// POST /api/litellm/key-requests. The ceiling and the team/member limits are
// checked by the server against the configuration and `getTeam`, not here.
export const CreateKeyRequestInputSchema = z.strictObject({
  teamId: z.string().min(1).max(128),
  ...RequestedSettings,
});
export type CreateKeyRequestInput = z.infer<typeof CreateKeyRequestInputSchema>;

// The stored item (LITELLM#KEYREQ#{requestId} / META). Optionals are absent,
// never null, so a stored item and the create body share their shapes.
export const KeyRequestSchema = z.strictObject({
  requestId: z.uuid(),
  teamId: z.string().min(1),
  requesterOid: z.string().min(1),
  ...RequestedSettings,
  status: KeyRequestStatusSchema,
  createdAt: Iso8601Schema,
  requestExpiresAt: Iso8601Schema,
  decidedBy: z.string().min(1).optional(),
  decidedAt: Iso8601Schema.optional(),
  rejectReason: BudgetResetReasonSchema.optional(),
  revealExpiresAt: Iso8601Schema.optional(),
  // The LiteLLM key's token hash, set at the reveal. Never the key value.
  tokenId: z.string().min(1).optional(),
  version: z.number().int().min(1),
});
export type KeyRequest = z.infer<typeof KeyRequestSchema>;

const Person = z.object({
  oid: z.string().min(1),
  displayName: z.string().nullable(),
  email: z.string().nullable(),
});

// One row of GET /api/litellm/key-requests. `status` is the effective status
// (expiry computed on read from requestExpiresAt / revealExpiresAt).
export const KeyRequestViewSchema = z.object({
  id: z.uuid(),
  teamId: z.string().min(1),
  teamName: z.string().nullable(),
  requester: Person,
  models: z.array(z.string()),
  maxBudget: z.number().nullable(),
  budgetDuration: z.string().nullable(),
  rpmLimit: z.number().nullable(),
  tpmLimit: z.number().nullable(),
  expiryDays: z.number().int().min(1),
  alias: z.string().nullable(),
  reason: z.string().nullable(),
  status: KeyRequestStatusSchema,
  createdAt: Iso8601Schema,
  requestExpiresAt: Iso8601Schema,
  decidedAt: Iso8601Schema.nullable(),
  decidedBy: Person.nullable(),
  rejectReason: z.string().nullable(),
  revealExpiresAt: Iso8601Schema.nullable(),
  tokenId: z.string().nullable(),
});
export type KeyRequestView = z.infer<typeof KeyRequestViewSchema>;

// GET /api/litellm/key-requests (own) and ?teamId= (open requests of a team,
// for its deciders).
export const KeyRequestListQuerySchema = z.strictObject({
  teamId: z.string().min(1).max(128).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
export const KeyRequestListResponseSchema = z.object({
  items: z.array(KeyRequestViewSchema),
  cursor: z.string().optional(),
});
export type KeyRequestListResponse = z.infer<
  typeof KeyRequestListResponseSchema
>;

export const CreateKeyRequestResponseSchema = z.object({
  request: KeyRequestViewSchema,
});

// POST .../[id]/approve carries no key and no body.
export const ApproveKeyRequestResponseSchema = z.object({
  request: KeyRequestViewSchema,
});

export const RejectKeyRequestInputSchema = z.strictObject({
  reason: BudgetResetReasonSchema.optional(),
});
export type RejectKeyRequestInput = z.infer<typeof RejectKeyRequestInputSchema>;
export const RejectKeyRequestResponseSchema = z.object({
  request: KeyRequestViewSchema,
});

// POST .../[id]/reveal: the only place a key value appears (no-store, LT9).
export const KeyRevealResponseSchema = z.object({
  key: z.string().min(1),
  tokenId: z.string().min(1).optional(),
  expires: z.string().optional(),
});
export type KeyRevealResponse = z.infer<typeof KeyRevealResponseSchema>;
