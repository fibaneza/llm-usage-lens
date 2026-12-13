// Public entry for @llm-usage-lens/shared — the package.json "exports" map
// points here. Explicit named re-exports of the public API, not a directory
// barrel (Rule 60.28). Imported by both apps/dashboard and apps/collector.
// See docs/specs/2026-05-15-system-architecture.md — "Shared code layout".

export {
  MODEL_KEYS,
  MODEL_META,
  ModelKeySchema,
  normalizeModelId,
} from "./models";
export type { ModelKey, ModelMeta } from "./models";

export { IdentityRecordSchema } from "./identity";
export type { IdentityRecord } from "./identity";

export {
  BedrockPriceEntrySchema,
  BedrockPriceTableSchema,
  lookupBedrockPrice,
} from "./prices/price-table";
export type { BedrockPriceEntry } from "./prices/price-table";
export { BEDROCK_PRICES_AP_SOUTHEAST_2 } from "./prices/bedrock-ap-southeast-2";

export { COLLECTOR_REGION } from "./region";

export { runBounded } from "./run-bounded";

export {
  AccountIdSchema,
  Iso8601Schema,
  UtcDaySchema,
} from "./schemas/primitives";

export {
  AccountMetaSchema,
  CreateAccountInputSchema,
  CreateAccountRequestSchema,
  UpdateAccountPatchSchema,
} from "./schemas/account-meta";
export type {
  AccountMeta,
  CreateAccountInput,
  CreateAccountRequest,
  UpdateAccountPatch,
} from "./schemas/account-meta";

export {
  AttributionEntrySchema,
  DailyRollupBaseSchema,
  DailyRollupSchema,
  DatedDailyRollupSchema,
  ModelUsageSchema,
  ModelUsageWriteSchema,
} from "./schemas/daily-rollup";
export type {
  AttributionEntry,
  DailyRollup,
  DatedDailyRollup,
  ModelUsage,
} from "./schemas/daily-rollup";

export { DailyRollupItemSchema } from "./schemas/daily-rollup-item";
export type { DailyRollupItem } from "./schemas/daily-rollup-item";

export {
  NON_MODEL_CATEGORIES,
  NonModelCategorySchema,
  NonModelChargeSchema,
} from "./schemas/non-model-charge";
export type {
  NonModelCategory,
  NonModelCharge,
} from "./schemas/non-model-charge";

export {
  API_ERROR_CODES,
  ApiErrorBodySchema,
  ApiErrorCodeSchema,
  apiResponseSchema,
  apiSuccessSchema,
} from "./schemas/api";
export type { ApiErrorBody, ApiErrorCode } from "./schemas/api";

export {
  AccountListSchema,
  DepartmentDetailResponseSchema,
  DepartmentsResponseSchema,
  OverviewResponseSchema,
  RankingResponseSchema,
  ServiceListRowSchema,
  UserListRowSchema,
  ServicesResponseSchema,
  SyncStatusResultSchema,
  TeamDetailResponseSchema,
  TeamsResponseSchema,
  UsersResponseSchema,
} from "./schemas/api-responses";
export type {
  AttributionRow,
  DailyTrendPoint,
  DepartmentDetailResponse,
  DepartmentRow,
  ModelBreakdown,
  NonModelCategoryTotal,
  OverviewResponse,
  RankingRow,
  ServiceListRow,
  UserListRow,
  ServiceRow,
  SyncStatusResult,
  TeamDetailResponse,
  TeamRow,
  Totals,
  UserRow,
} from "./schemas/api-responses";

export { HealthResponseSchema } from "./schemas/health";
export type { HealthResponse } from "./schemas/health";

export {
  SYNC_STATUSES,
  SyncErrorSchema,
  SyncStatusSchema,
} from "./schemas/sync-status";
export type { SyncError, SyncStatus } from "./schemas/sync-status";

export {
  DEFAULT_RANKING_LIMIT,
  MAX_RANGE_DAYS,
  MAX_RANKING_LIMIT,
  RANKING_SORT_FIELDS,
  RANKING_TABS,
  DateRangeQuerySchema,
  RankingQuerySchema,
  RankingTabSchema,
  TeamsQuerySchema,
} from "./schemas/queries";
export type {
  DateRangeQuery,
  RankingQuery,
  RankingTab,
  TeamsQuery,
} from "./schemas/queries";

export {
  GSI1_NAME,
  META_SK,
  SYNC_SK,
  SYSTEM_PK,
  TABLE_NAME_DEFAULT,
  accountPk,
  dailySk,
  datePk,
  deptPk,
} from "./table";
export {
  BEDROCK_COST_SERVICE,
  BEDROCK_EDITION_SUFFIX,
  classifyUsageType,
  isBedrockCostService,
} from "./usage-type";
export type { UsageTypeClassification } from "./usage-type";
export { GroupMappingInputSchema } from "./group-mapping";
export type { GroupMappingInput } from "./group-mapping";
export { GroupMappingBaseSchema, GroupMappingSchema } from "./group-mapping";
export type { GroupMapping } from "./group-mapping";
export { canonicalUsageIdentity, canonicaliseByUser } from "./usage-identity";
export type { CanonicalUsageIdentity } from "./usage-identity";

export {
  AUDIT_ACTIONS,
  AccessSourceSchema,
  AdminScopeRowSchema,
  AdminScopeSchema,
  AcceptInviteBodySchema,
  AuditActionSchema,
  AuditItemSchema,
  AuditRecordSchema,
  AuditSnapshotSchema,
  DEFAULT_DEPARTMENT_VISIBILITY,
  DEFAULT_TEAM_VISIBILITY,
  DepartmentVisibilitySchema,
  GrantableRoleSchema,
  IdentityDetailSchema,
  IdentityLinkSchema,
  InviteCandidateIdentitySchema,
  InviteCandidateSchema,
  InviteCandidateSignalSchema,
  LocalUserSchema,
  MemberAffiliationSchema,
  MemberRowSchema,
  OrgUnitsSchema,
  PasswordUserInputSchema,
  PasswordUserListItemSchema,
  PasswordUserSchema,
  PendingItemSchema,
  StaleAccessRowSchema,
  RoleGrantSchema,
  ScopeTypeSchema,
  TeamVisibilitySchema,
  UsageKeyClaimSchema,
  auditCategory,
  PerUserApprovalSchema,
  PersonInviteSchema,
  PersonStateSchema,
  AUDIT_VIEW_MAX_DAYS,
  AUDIT_VIEW_PAGE_SIZE,
  AUDIT_VIEW_SCAN_LIMIT,
  AuditViewPageSchema,
  AuditViewQuerySchema,
  AuditViewRecordSchema,
  isAdminScopeSuspended,
  sanitizeAuditSnapshot,
} from "./schemas/access-control";
export type {
  AccessSource,
  AdminScope,
  AdminScopeRow,
  MemberRow,
  OrgUnits,
  AuditAction,
  AuditRecord,
  AuditSnapshot,
  AuditViewPage,
  AuditViewQuery,
  AuditViewRecord,
  DepartmentVisibility,
  GrantableRole,
  IdentityDetail,
  IdentityLink,
  InviteCandidate,
  InviteCandidateIdentity,
  InviteCandidateSignal,
  LocalUser,
  MemberAffiliation,
  PasswordUser,
  PasswordUserInput,
  PasswordUserListItem,
  PendingItem,
  StaleAccessRow,
  PerUserApproval,
  PersonInvite,
  RoleGrant,
  TeamVisibility,
  UsageKeyClaim,
} from "./schemas/access-control";

export {
  AFFILIATION_SK,
  GROUPMAPS_GSI1PK,
  IDENTS_GSI1PK,
  LINK_SK,
  LOCALUSERS_GSI1PK,
  OWNER_SK,
  ROLEGRANTS_GSI1PK,
  adminScopeSk,
  adminsGsi1pk,
  auditPk,
  auditSk,
  groupMapPk,
  localUserPk,
  membersGsi1pk,
  pendingPk,
  roleGrantGsi1sk,
  roleGrantSk,
  usageKeyPk,
  visibilityPk,
  ACCOUNTS_GSI1PK,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  accountRegistrySk,
} from "./table";
export type { ScopeType } from "./table";

export {
  ConnectionTestResultSchema,
  LiteLLMConnectionSchema,
  LiteLLMConnectionStatusSchema,
  liteLLMEdition,
} from "./schemas/litellm";
export type {
  ConnectionTestResult,
  LiteLLMConnection,
  LiteLLMConnectionStatus,
} from "./schemas/litellm";

export {
  LITELLM_OPERATION_NAMES,
  LiteLLMGatewayConfigSchema,
  LiteLLMOperationNameSchema,
  OperationTogglesSchema,
  OperationTogglesViewSchema,
  TeamLinkSchema,
} from "./schemas/litellm-gateway";
export type {
  LiteLLMGatewayConfig,
  LiteLLMOperationName,
  OperationToggles,
  OperationTogglesView,
  TeamLink,
} from "./schemas/litellm-gateway";

export {
  BedrockGatewayConfigSchema,
  BedrockGatewayPutSchema,
  BedrockGatewayViewSchema,
  GatewayPrincipalSchema,
} from "./schemas/bedrock-gateway";
export type {
  BedrockGatewayConfig,
  BedrockGatewayPut,
  BedrockGatewayView,
} from "./schemas/bedrock-gateway";

export {
  CombinedMeResponseSchema,
  CombinedOrganisationFigureSchema,
  CombinedOrganisationResponseSchema,
  CombinedPersonFigureSchema,
  CombinedTeamFigureSchema,
  CombinedTeamResponseSchema,
  CombinedTeamsResponseSchema,
  CombinedVisibilitySchema,
} from "./schemas/combined";
export type {
  CombinedMeResponse,
  CombinedOrganisationFigure,
  CombinedOrganisationResponse,
  CombinedPersonFigure,
  CombinedTeamFigure,
  CombinedTeamResponse,
  CombinedTeamsResponse,
  CombinedVisibility,
} from "./schemas/combined";

export { AppConfigSchema } from "./schemas/app-config";
export type { AppConfig } from "./schemas/app-config";

export {
  LiteLLMAuditResponseSchema,
  LiteLLMKeysResponseSchema,
  LiteLLMMeResponseSchema,
  LiteLLMMembersResponseSchema,
  LiteLLMModelsResponseSchema,
  LiteLLMOrgDailyRowSchema,
  LiteLLMProxyTeamDailyResponseSchema,
  LiteLLMOrgResponseSchema,
  LiteLLMProxyTeamMembersResponseSchema,
  LiteLLMProxyTeamResponseSchema,
  LiteLLMSpendLogsResponseSchema,
  LiteLLMTeamDetailResponseSchema,
  LiteLLMUserDetailResponseSchema,
  LiteLLMUserSearchResponseSchema,
  MemberSumCoverageSchema,
  MemberSumSchema,
  SpendSourceSchema,
} from "./schemas/litellm-views";

export {
  LiteLLMUserMembershipSchema,
  LiteLLMUserMembershipsResponseSchema,
} from "./schemas/litellm-user-memberships";
export type {
  LiteLLMUserMembership,
  LiteLLMUserMembershipsResponse,
} from "./schemas/litellm-user-memberships";

export {
  IdentityMapRuleListSchema,
  IdentityMapRuleSchema,
  IdentityMapRulesInputSchema,
  IdentityMapRulesSchema,
  MAX_IDENTITY_MAP_RULES,
  mapUsageKeyToEmail,
  suggestIdentityLinks,
} from "./identity-map-rules";
export type {
  IdentityLinkSuggestion,
  IdentityMapRule,
  IdentityMapRules,
} from "./identity-map-rules";
export { MeResponseSchema, MeUsageResponseSchema } from "./schemas/me";
export {
  APP_TEAM_ID_PREFIX,
  AppTeamIdSchema,
  AppTeamNameSchema,
  AppTeamSchema,
  CreateAppTeamInputSchema,
  CreateAppTeamResponseSchema,
  DeleteAppTeamInputSchema,
  UpdateAppTeamInputSchema,
  OrgUnitTeamSchema,
  OrgUnitsResponseSchema,
  appTeamNameKey,
  isReservedTeamId,
} from "./schemas/app-team";
export type {
  AppTeam,
  CreateAppTeamInput,
  UpdateAppTeamInput,
  OrgUnitsResponse,
} from "./schemas/app-team";

export {
  ApproveBudgetResetResponseSchema,
  BUDGET_RESET_INELIGIBLE_REASONS,
  BUDGET_RESET_REQUEST_STATUSES,
  BUDGET_RESET_TRIGGERS,
  BudgetResetReasonSchema,
  BudgetResetRequestListQuerySchema,
  BudgetResetRequestListResponseSchema,
  BudgetResetRequestSchema,
  BudgetResetRequestStatusSchema,
  BudgetResetRequestViewSchema,
  BudgetResetSchema,
  CreateBudgetResetRequestInputSchema,
  DenyBudgetResetResponseSchema,
  MarkNotificationsReadInputSchema,
  MarkNotificationsReadResponseSchema,
  MyBudgetResetRequestsSchema,
  NOTIFICATION_KINDS,
  NotificationIdSchema,
  NotificationKindSchema,
  NotificationListQuerySchema,
  NotificationListResponseSchema,
  NotificationSchema,
  NotificationViewSchema,
} from "./schemas/budget-reset";
export type {
  BudgetReset,
  BudgetResetRequest,
  BudgetResetRequestStatus,
  BudgetResetRequestView,
  CreateBudgetResetRequestInput,
  MyBudgetResetRequests,
  Notification,
  NotificationKind,
  NotificationView,
} from "./schemas/budget-reset";

export {
  BudgetResetCountsQuerySchema,
  BudgetResetCountsSchema,
} from "./schemas/budget-reset-counts";
export type { BudgetResetCounts } from "./schemas/budget-reset-counts";
export * from "./schemas/user-links";
export * from "./schemas/litellm-user-sync";
export * from "./schemas/key-requests";
export type { LiteLLMOrgDailyRow } from "./schemas/litellm-views";
