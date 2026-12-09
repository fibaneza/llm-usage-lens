// Source: Design System — Caching Strategy (PERF-2): query keys come from this
// one factory, so hooks, prefetch and invalidation share them and an
// invalidation cannot miss a query through a mistyped key. Rollup-derived
// reads sit under `["rollups"]`, LiteLLM reads under `["litellm"]`, access
// reads under `["access"]` and the sync status at `["sync-status"]` (the first
// segment RefreshButton tells it apart by). Rule 60.10: authorization data
// (access) is a family of its own, never invalidated by a sync.
type Params = Record<string, string>;

export const queryKeys = {
  rollups: {
    all: ["rollups"] as const,
    overview: (params: Params) => ["rollups", "overview", params] as const,
    ranking: (params: Params) => ["rollups", "ranking", params] as const,
    departments: (params: Params) =>
      ["rollups", "departments", params] as const,
    department: (id: string, params: Params) =>
      ["rollups", "department", id, params] as const,
    teams: (params: Params) => ["rollups", "teams", params] as const,
    team: (id: string, params: Params) =>
      ["rollups", "team", id, params] as const,
    services: (params: Params) => ["rollups", "services", params] as const,
    users: (params: Params) => ["rollups", "users", params] as const,
    meUsage: (params: Params) => ["rollups", "me-usage", params] as const,
  },
  syncStatus: {
    all: ["sync-status"] as const,
  },
  litellm: {
    all: ["litellm"] as const,
    // One LiteLLM read named by its own segments (`useLiteLLMQuery`).
    read: (...key: readonly string[]) => ["litellm", ...key] as const,
    me: ["litellm", "me"] as const,
    gateway: ["litellm", "gateway"] as const,
    connection: ["litellm", "connection"] as const,
    toggles: ["litellm", "toggles"] as const,
    teamLinks: ["litellm", "team-links"] as const,
    usersList: ["litellm", "users-list"] as const,
    keyRequests: ["litellm", "key-requests"] as const,
    linkPick: (term: string) => ["litellm", "link-pick", term] as const,
    combined: (path: string) => ["litellm", "combined", path] as const,
    userMemberships: (litellmUserId: string) =>
      ["litellm", "user", litellmUserId, "memberships"] as const,
    proxyTeamMembers: (litellmTeamId: string) =>
      ["litellm", "proxy-team-members", litellmTeamId] as const,
    teamMemberSum: (teamId: string, dateFrom: string, dateTo: string) =>
      ["litellm", "team-member-sum", teamId, dateFrom, dateTo] as const,
    // A team's detail read: `teamId` alone is the prefix of every part.
    team: (teamId: string, ...parts: readonly string[]) =>
      ["litellm", "team", teamId, ...parts] as const,
  },
  access: {
    all: ["access"] as const,
    orgUnits: ["access", "org-units"] as const,
    identities: ["access", "identities"] as const,
    admins: (scopeKey: string | undefined) =>
      ["access", "admins", scopeKey] as const,
    members: (teamId: string | undefined) =>
      ["access", "members", teamId] as const,
    pending: (teamId: string | null) => ["access", "pending", teamId] as const,
    stale: (teamId: string | null) => ["access", "stale", teamId] as const,
    audit: (resetKey: unknown, cursor: unknown) =>
      ["access", "audit", resetKey, cursor] as const,
    groupMappings: ["access", "group-mappings"] as const,
    inviteCandidates: (teamId: string, inviteKey: string) =>
      ["access", "invite-candidates", teamId, inviteKey] as const,
    identityDirectory: (term: string) =>
      ["access", "identity-directory", term] as const,
    identityLinks: (oid: string | undefined) =>
      ["access", "identity-links", oid] as const,
    perUserApproval: ["access", "per-user-approval"] as const,
    roleGrants: ["access", "role-grants"] as const,
    passwordSignIn: ["access", "password-sign-in"] as const,
    passwordUsers: ["access", "password-users"] as const,
    visibility: {
      all: ["access", "visibility"] as const,
      team: (teamId: string) =>
        ["access", "visibility", "team", teamId] as const,
      department: (departmentId: string | undefined) =>
        ["access", "visibility", "department", departmentId] as const,
    },
  },
  accounts: ["accounts"] as const,
  me: ["me"] as const,
  meIdentity: ["me", "identity"] as const,
  identity: (oid: string) => ["identity", oid] as const,
  createdTeams: ["usage", "created-teams"] as const,
  budgetResetRequests: {
    all: ["budget-reset-requests"] as const,
    mine: ["budget-reset-requests", "mine"] as const,
    team: (teamId: string) =>
      ["budget-reset-requests", "team", teamId] as const,
  },
  budgetResets: (dateFrom: string, dateTo: string) =>
    ["budget-resets", dateFrom, dateTo] as const,
  notifications: ["notifications"] as const,
  identityMapRules: {
    all: ["identity-map-rules"] as const,
    suggestions: ["identity-map-rules", "suggestions"] as const,
    suggestionsFor: (dateFrom: string, dateTo: string) =>
      ["identity-map-rules", "suggestions", dateFrom, dateTo] as const,
  },
  manageUsers: {
    all: ["manage", "users"] as const,
    pending: ["manage", "users", "pending-links"] as const,
    pendingFor: (term: string) =>
      ["manage", "users", "pending-links", term] as const,
    directory: ["manage", "users", "directory"] as const,
    directoryFor: (sortKey: string, dir: string, term: string | null) =>
      ["manage", "users", "directory", sortKey, dir, term] as const,
  },
} as const;
