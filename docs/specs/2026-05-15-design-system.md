# Design System Spec

**Status:** Draft
**Date:** 2026-05-15
**Scope:** Visual design system, UI/UX standards, and technology stack for the LLM Usage Lens

---

## Overview

Enterprise analytics dashboard for tracking AWS Bedrock usage and cost across an organization. Optimized for data density, readability, and light mode.

## Technology Stack

| Layer | Technology | Version/Notes |
|-------|-----------|---------------|
| **Framework** | Next.js (App Router) | Latest stable, Server Components, Route Handlers. `agentRules: false` in `next.config.ts`, and `apps/dashboard/AGENTS.md` is git-ignored (coordinator decision, 2026-11-18, SEC1): from 16.4, `next dev` writes agent instructions into `AGENTS.md` and asks agents to run a network feedback command; this project's agent guidance is `CLAUDE.md` and `.claude/rules` only (Rule 00), so tool-injected agent files are not accepted |
| **Language** | TypeScript | Strict mode, 6.x |
| **Runtime** | Node.js | 24 LTS (24.22.3, pinned in the image, `.nvmrc` and CI; user, 2026-11-18: "upgrade to node.js version to the latest 24.x.x"; previously 22 LTS) |
| **Package Manager** | pnpm | Fast, disk-efficient, lockfile |
| **Styling** | Tailwind CSS | v4+ |
| **UI Components** | shadcn/ui | Copy-paste components on Radix UI primitives (the `radix-ui` umbrella package). The compact refresh adds Breadcrumb, Collapsible, Switch and Alert with no new npm dependency; Sonner, data grids, animation and layout libraries are not used (agent decision, 2026-11-16) |
| **Design patterns** | UI UX Pro Max | Component patterns, accessibility, interactions |
| **Authentication** | Auth.js (NextAuth v5) | Microsoft Entra ID provider; provider-agnostic, swappable in `apps/dashboard/auth.ts` |
| **Validation** | Zod | v4, all API boundaries and form inputs |
| **Charts** | Recharts | Stacked area, bar, donut charts |
| **Icons** | Lucide React | SVG-based, consistent stroke width |
| **Tables** | TanStack Table | Sorting, filtering, pagination |
| **Data Fetching** | TanStack Query | Server state cache, auto-refetch, deduplication |
| **URL State** | nuqs | Type-safe search params (filters, date ranges, tabs) |
| **Dates** | date-fns | Tree-shakeable, TypeScript-native |
| **Class Merging** | tailwind-merge + clsx | Conditional Tailwind classes without conflicts |
| **AWS SDK** | @aws-sdk/lib-dynamodb | DynamoDB document client |
| **Monitoring** | OpenTelemetry (`@vercel/otel`) | OTLP export of errors, traces, and metrics to the Prometheus/Loki/Grafana stack (Grafana Cloud free tier in production) |
| **Env Validation** | @t3-oss/env-nextjs | Type-safe environment variables with Zod |
| **Config File** | yaml | Parses `apps/dashboard/config/config.yaml` (YAML 1.2, safe options only), validated with Zod (`AppConfigSchema`); server-only (System Architecture — *Configuration file*; added 2026-11-17, unit CFG) |
| **Server Actions** | next-safe-action | Type-safe actions with Zod validation and rate limiting |
| **Linting** | ESLint v9 | Flat config (`eslint.config.ts`) |
| **Formatting** | Prettier | Code formatting, paired with ESLint |
| **Git Hooks** | Husky + lint-staged | Pre-commit: ESLint + Prettier on staged files |
| **Secret Detection** | gitleaks | Pre-commit scan for AWS keys, `AUTH_SECRET`, OAuth client secrets, tokens |

## Technology Decisions

Decisions on technologies evaluated and excluded, with rationale:

| Technology | Decision | Rationale |
|---|---|---|
| **GraphQL** | Not used | One client, one data source (DynamoDB), fixed access patterns. Route Handlers with Zod validation are simpler and sufficient. GraphQL would add schema definitions, resolvers, and a server layer with no flexibility benefit. |
| **gRPC** | Not used | No service-to-service communication. Browser clients need a gRPC-Web proxy — extra infra for no gain. Dashboard refreshes hourly, not real-time streaming. Single language (TypeScript) across the stack. |
| **Redux** | Not used | Read-heavy dashboard with minimal client state. TanStack Query handles server state, nuqs handles URL state, React useState handles UI state. Redux would add boilerplate (store, slices, reducers) with nothing to manage. |
| **Zustand** | Not used | Same reasoning as Redux. No complex shared client state (no shopping cart, drag-and-drop, or real-time collaboration). If needed in the future, Zustand would be the lightweight choice over Redux. |
| **Sentry** | Not used (OpenTelemetry instead) | Sentry's free Developer tier is a 30-day trial only — beyond that it is a paid SaaS. The project already runs an OpenTelemetry Collector + Prometheus + Loki + Grafana stack (devcontainer) for Claude Code telemetry; exporting the dashboard's errors and traces to that same stack reuses existing infrastructure at no cost, with Grafana Cloud's free tier in production. |
| **DynamoDB DAX** | Not used | Data updates once per hour. Next.js server cache (1hr TTL) already reduces DynamoDB reads to ~1/hour per unique query. DAX adds cost with no benefit at this refresh rate. |
| **Redis / Valkey** | Not used (re-evaluated 2026-11-17: gated) | Same reasoning as DAX. Next.js built-in cache + TanStack Query client cache are sufficient for hourly-updating data. No extra infrastructure to manage. Re-evaluated with the Phase 5 *Performance and caching* task: a shared cache only helps once the LiteLLM read cache exists and the two production tasks disagree after a write; it is built as unit PERF-5 only when a trigger in `docs/future-improvements.md` — *Shared cache (Valkey)* is met. |
| **Browser storage for query data** | Not used (decided 2026-11-17, user) | Persisting the TanStack Query cache to `localStorage` or `sessionStorage` would keep scoped cost data in the browser after sign-out, against the intent of `Cache-Control: private, no-store` (Access Control — *Enforcement* item 4, T14). The in-memory query cache covers in-app navigation. |
| **Vite** | Not used | Next.js has its own bundler (Turbopack in dev, Webpack in production). Adding Vite would conflict with Next.js's build pipeline. *Note (2026-11-18, SEC1):* `vite` is a root dev dependency only to pin a patched version of the Vite that Vitest already uses (dependency audit); it is not an app bundler. |
| **Docker** | Deferred to deployment phase | Not needed for local development — `pnpm dev` is simpler. Will add Dockerfile when deploying the Next.js app. DynamoDB Local does run in Docker (the one exception during development). |
| **Tremor** | Not used (Recharts instead) | Recharts gives finer control over chart internals and has a larger ecosystem. Tremor's component layer overlaps with shadcn/ui, which would create two competing component systems. |
| **Plain React SPA** | Not used (Next.js kept) | Replacing Next.js with a client-only React SPA (e.g. Vite) was evaluated. Rejected: the server-only data boundary (Rule 10) depends on Server Components and Route Handlers reading DynamoDB with the AWS SDK credential chain. A SPA pushes AWS access to the browser or forces a separate API Gateway + Lambda tier — extra infrastructure that duplicates what Next.js Route Handlers already provide. Auth.js session handling, the 1-hour server cache (matching the Lambda cycle), and per-section SSR/Suspense streaming are also lost in a SPA. Next.js stays. |

## Authentication

- **Library:** Auth.js (NextAuth v5) — the provider abstraction. Switching identity providers is a config change in `apps/dashboard/auth.ts` (plus its variables in `env.ts`); pages, proxy, and route guards use Auth.js session APIs and never change.
- **Identity provider:** Microsoft Entra ID in production. Recommended start: a free Entra tenant, developing against the real provider from day one; without a tenant, a dev-only local login is available outside production (System Architecture spec — *Authentication & Access*, decided 2026-10-29).
- **Access model:** role-based and scope-limited from Phase 4R ([Access Control spec](2026-11-10-access-control.md) — *Roles*, *Enforcement*); until then every authenticated member reads all data and account mutations require `Admin`.
- **Session:** Auth.js encrypted JWT session cookie; it ends 8 hours after sign-in regardless of activity (System Architecture — *Authentication & Access*).
- **Proxy:** Auth.js in the Next.js proxy (`proxy.ts`) protects all `/dashboard/*` and `/api/*` routes except `/api/health` (Platform spec).
- **Sign-in page:** One action per configured provider — "Sign in with Microsoft" when Entra ID is configured, a local dev sign-in only when the dev login is enabled outside production, and an email + password form (no code step since 2026-11-27, Access Control D38) while password sign-in is on (Access Control — *Password users*, amended 2026-11-14). ~~The master user has its own link.~~ *(superseded 2026-11-26, unit SI1, decision 4 under *The forms*: the master user's form opens from a disclosure button, "Sign in as master user", on the same page.)* No sign-up — identities are managed in Entra ID or by an `internal-admin`. A setup page (`/account/setup`) sets a password user's password from a one-time link (no authenticator code since 2026-11-27, D38); signed-in password users change their password on the **Account page** (`/dashboard/account`, linked from the user menu; Access Control — *Password users*, D30).
  - **The forms (unit SI1, user, 2026-11-25: "3 input fields without any
    information"; D-R3-15; Q-R3-3, user, 2026-11-25).** Each method is one titled group. Every field
    has a **visible label** bound to it; a placeholder or an `aria-label`
    alone is not a label. Email and password: "Email", "Password" (with a
    show / hide control). The master user's form is not on the page until
    "Sign in as master user" is chosen; its fields are "Username" and
    "Password". `autocomplete` is `username` and `current-password`.
    (The "Authenticator code" field of both forms was removed 2026-11-27,
    unit AU1, Access Control D38.) A failed password or master
    sign-in shows one message, "Those details are not right. Check them and
    try again.", whatever the cause (Access Control — T20, T23); nothing the
    person typed goes into the URL. The email and password form is absent
    while password sign-in is off (Access Control — D24): the page reads
    the switch on the server per request, never from a cache, and when
    that read fails the form is absent and the other methods still show
    (fail closed). The developer sign-in's Role field is a `NativeSelect`
    (unit FX2, 2026-11-26).

  *Tests (unit SI1).*

  | Test | Proves |
  |---|---|
  | T-SI1 | Every field of every form has a visible label bound to it; the code field's hint; show / hide on the password; `autocomplete` kept |
  | T-SI2 | One titled group per enabled method; the master form opens from "Sign in as master user"; nothing renders for a method that is off |
  | T-SI3 | A password user signs in with email and password (the code part superseded 2026-11-27, D38) |
  | T-SI4 | One message for an unknown, disabled, locked or SSO-bound user, a wrong password and a wrong code; the same message for the master user; no credential in the URL |
  | T-SI5 | The form is absent while password sign-in is off |
  | T-SI6 | Lockout, the security event per attempt and the audit record are unchanged |
  | T-SI7 | E2E: each form at 375px and desktop, axe clean; sign-in under the base path |

  *How SI1 builds it (agent decisions, 2026-11-26, unit SI1).*
  - **The action never refuses on its own.** `signInWithPassword` in `auth.ts` parses each field with a Zod schema that turns a missing, non-string or over-long value into an empty string (`z.string().max(256).catch("")`). ~~so every attempt reaches the `password` provider, its lockout and its dummy-hash work~~ *(superseded 2026-11-26, SI1 review Q-B1: not every attempt reaches the hash or the lockout)*: the action never refuses on its own, so the provider is the only place that decides; every valid-shaped attempt gets the same Argon2id work whether the account exists or not; malformed input is refused by the provider's schema and says nothing about any account; the lockout applies to existing usable accounts (T20, T23). Reason: an early refusal in the action would answer faster than a real check and so tell an invalid input from a wrong password (T23). The provider's own schema stays the validation; Rule 60.15's "Zod input" is this parse.
  - **The master user's message comes from the page.** `signInWithMasterUser` is unchanged; `app/sign-in/page.tsx` wraps it in a page-local server action that returns the generic `{ ok: false }` on an Auth.js `AuthError` and rethrows anything else (the success redirect). Reason: only the new action may be added to `auth.ts` in this unit, and the provider's behaviour and its suites stay as they are.
  - **The switch read fails closed.** `getPasswordSignIn()` is read per request in the page; a failed read hides the email and password group, records the error to OpenTelemetry and leaves the other methods (D24).
  - **The master form is a disclosure.** "Sign in as master user" is a button with `aria-expanded`; the form is not in the page until it is chosen, and its submit button reads "Sign in".
- **User menu:** Custom user menu in the top bar backed by the Auth.js session: avatar, name, email, the caller's role label(s), the sign-in method and sign out. Role and sign-in method were added on 2026-11-11 (user direction).
  - **Role labels** come from one map in `lib/auth/roles.ts` (Rule 50.3), never from string literals in the component: `internal-admin` → "Admin", `internal-org-admin` → "Org admin", `internal-auditor` → "Auditor", `internal-viewer` → "Viewer". The menu shows the session's global roles in `GLOBAL_ROLES` order, comma-separated; a session role with no label is not shown. Scoped admin grants (`internal-team-admin`) are not shown: they are authorization data read per request, not session data (Access Control — *Enforcement*).
  - **Sign-in method labels** come from the same module: `entra` → "Microsoft Entra ID", `master` → "Master user (break-glass)", `local` → "Local login (dev)". A session without a valid `authMethod` shows no sign-in method line.
- **Roles:** global `internal-admin`, `internal-org-admin`, `internal-auditor`, `internal-viewer` and scoped `internal-team-admin` ([Access Control spec](2026-11-10-access-control.md) — *Roles*; replaces the single `Admin` role from Phase 4R). The UI hides what the caller cannot use; the server enforces it regardless of the UI.

## Data Access Boundary

DynamoDB and the AWS SDK are **server-only**. Client Components never access the database.

- Data-access functions live in `apps/dashboard/lib/data/` and import `server-only` — imported only by Route Handlers and Server Components. A client-side import is a build error.
- **Client Components** get data two ways: as props from a Server Component, or via TanStack Query calling a same-origin Route Handler over HTTP. They never import `apps/dashboard/lib/data/` or the AWS SDK.
- **Route Handlers** (`apps/dashboard/app/api/*`) are the only HTTP-reachable backend: check the Auth.js session and the caller's permission through the policy module (Access Control spec — *Enforcement*), validate input with Zod, query DynamoDB, return the standardized `{ data }` / `{ error }` shape.
- AWS credentials and the AWS SDK never ship to the browser.

## Caching Strategy

Data updates once per hour (Lambda cycle), making caching highly effective:

| Layer | Tool | TTL | What it caches |
|---|---|---|---|
| **Server** | Next.js `unstable_cache` / fetch cache | 1 hour (matches Lambda cycle) | DynamoDB query results in Route Handlers — rollups cached per UTC day; account lists tagged and invalidated on account writes |
| **Server** | Next.js `unstable_cache` | 5 minutes | `SyncStatus` — `SyncCountdown` reads `nextScheduledAt`, and `unstable_cache` serves the stale value while it refreshes, so an hour would show a past time |
| **Client** | TanStack Query `staleTime` | 5-10 minutes | Prevents re-fetching on tab/filter switches |
| **Static** | Next.js static assets | Immutable | JS bundles, fonts, icons |

All users see the same data (no per-user cache fragmentation). Combined with TanStack Query deduplication, DynamoDB gets hit approximately once per hour per unique query pattern, not once per user request.

**Per-day rollup entries and `cacheMaxMemorySize` (agent decision, 2026-12-09, PERF-0; Rule 00.3).** Next's in-memory data cache defaults to 50 MB and an entry is capped at 2 MB. Estimate from item sizes (JSON length of the `db:seed:large` rollups built by `scripts/lib/seed-data.ts`; no production build was run): 50 accounts x 90 days is 4,500 rollups, the largest one-day entry is about 0.48 MB (under the 2 MB cap) and the 90 day entries total about 40 MB (the `ranking` profile, 30 days, about 10 MB, shares the same day keys). That fits in 50 MB, so `cacheMaxMemorySize` is **not** set. Reason: the margin is about 20 %, and the cache evicts least-recently-used entries, so an overflow costs a DynamoDB re-read of a day, never a wrong answer, while a larger cap raises the Fargate task's resident memory, which is fixed. Revisit when PERF-0's `perf:baseline` run against a production build shows evictions (repeat requests staying slow) or the account count passes 50.

**Additions (Phase 5 *Performance and caching*, user direction 2026-11-17; each row applies from the unit that builds it).**

| Layer | Tool | TTL | What it holds | Unit |
|---|---|---|---|---|
| **Server, one request** | Request memo (`lib/api/request-memo.ts`, `AsyncLocalStorage` opened by `withRoute` for `GET`) | The request | Repeated reads inside one request: the LiteLLM connection item, operation toggles, team links, role grants, the identity link, the caller's scope. Never shared between requests, so authorization data is still read per request (Access Control — *Enforcement* item 4) | PERF-1 |
| **Server** | `unstable_cache`, key includes the last sync run | 1 hour | Rollups per UTC day. A new sync changes the key, so new data shows on the next request on every task; with no new sync nothing is re-read | PERF-R |
| **Server, per task** | LiteLLM read cache (`lib/litellm/read-cache.ts`, in-process TTL + LRU) | 60 seconds; 5 minutes for the model list and email matches | Raw, scope-independent LiteLLM responses for the operations the LiteLLM spec — *Caching* lists; scope filtering, toggles and audit run after the read. Capped at 500 entries and 32 MB of response bodies; a body over 1 MB is not cached; the least recently used entry goes first. Reason: the Fargate task's memory is fixed and shared with Next.js's own cache (Platform — *Runtime*), so the cache must not grow with the number of teams, users or date ranges requested (agent decision, 2026-11-17; the numbers are checked against PERF-0's baseline when PERF-3 is built; **cap check, 2026-12-09, PERF-3 review W3:** the worst case in one task is Next's data cache at its 50 MB default (PERF-0 estimate: about 40 MB of per-day rollup entries) plus this cache at its 32 MB cap, about 82 MB of cached data against the task's 1024 MiB (`infra/lib/dashboard-service/task.ts`; Platform — *Runtime*), under 10 %, so the caps stay; no production-build run was made, so the figure is an estimate and is re-checked with PERF-4's `perf:baseline` run) | PERF-3 |
| **Client** | TanStack Query `gcTime` | 30 minutes | A page revisited within that time paints from memory while it revalidates. Reason: 30 minutes covers moving between pages in one working session and is shorter than the hourly sync; a painted entry is still revalidated by its `staleTime` and by the sync invalidation | PERF-2 |
| **Client** | TanStack Query `staleTime` | 10 minutes for rollup-derived queries; 60 seconds for LiteLLM queries | Rollup queries are also invalidated when the sync status reports a new run. Reason: rollups change only on a sync, so 10 minutes (the top of the existing 5-10 minute range) costs no freshness once the sync invalidates them; LiteLLM data changes on any write by any user, so 60 seconds matches the server read cache | PERF-2 |

- **Query keys** come from one factory (`lib/query/keys.ts`) with a `queryOptions` object per resource; hooks, prefetch and invalidation share it, so an invalidation cannot miss a query through a mistyped key (PERF-2).
- **Date-range changes keep the previous data on screen** (`placeholderData: keepPreviousData`) with the "updating" state the Ranking page shows, so a range change does not blank the page to skeletons (PERF-2).
- **Prefetch on intent:** a sidebar link prefetches its page's primary query on hover and focus, so the request starts before the click; it prefetches one query per link, not the whole page (PERF-2).
- **PERF-2 agent decisions (2026-12-09; Rule 00.3).**
  - *Key shape.* Rollup-derived reads are keyed under `["rollups", <resource>, ...]` (`rollups.all` is the one prefix the sync invalidation uses), LiteLLM reads under `["litellm", ...]`, access reads under `["access", ...]`, the sync status at `["sync-status"]`. Every other family keeps its old key shape under a named entry in the factory. Reason: an invalidation by one prefix reaches exactly one family, and Rule 60.10 keeps authorization data (access) and LiteLLM reads out of the sync invalidation. The command menu reuses the pages' rollup keys, so it and the page share one cache entry.
  - *Sync invalidation mount point.* `useInvalidateOnNewSync` runs in `SyncInvalidator`, rendered by the dashboard layout only when the caller sees the sync status (`scope.global`, the test `AppHeader` uses for `SyncStatusBadge` and `SyncCountdown`); it is not in the root `QueryProvider`. Reason: a caller who does not see the sync status gets no extra `/api/sync-status` request; for that caller the `RefreshButton` and the 10-minute `staleTime` remain. The first value seen, an unchanged `lastRunAt` and a never-synced answer invalidate nothing; a change invalidates `rollups.all` once.
  - *Prefetch links.* Overview, Ranking (default tab, 100 rows), Departments, Teams, Services and Users prefetch on pointer enter and focus; every other link (Management, Settings, Audit) has no rollup read and prefetches nothing, and My usage, which has one (`rollups.meUsage`), is excluded by decision. The range comes from the URL, else the configured default preset. Reason: one query per link; My usage's first read depends on the caller's identity state, so it is not worth a speculative request (corrected 2026-12-09, PERF-2 review W4).
  - *Updating state.* Overview, Departments, Teams, Services, Users and the Team and Department detail bodies keep the previous range on screen with `aria-busy="true"` (`UpdatingRegion`); the previous-period (change) read is ignored while it is a placeholder, so a change badge is never computed from another range.
  - *Sort-column lists.* Module constants named `*_SORT_KEYS` were renamed `*_SORT_COLUMNS`, because T-PF2-1 bans any `*_KEY(S) = [` array outside the factory.
- **Refresh:** the top bar's `RefreshButton` (*Component Inventory*) invalidates every query and sends `Cache-Control: no-cache` on that round of requests. The server honours it in two places only: `GET /api/sync-status` skips its 5-minute cache, and the LiteLLM read cache is bypassed and its entries replaced. **Built in two steps (D-R3-1, 2026-11-25):** unit RF1 builds the button, the `GET /api/sync-status` bypass with its 10-second limit, and the rollup cache key that includes the last sync run; the LiteLLM read-cache bypass landed with PERF-3 (2026-12-09), which added that cache: the refresh round now also carries the header on the `/api/litellm/**` requests (`fetchApi` adds it only while a refresh round is open), and only the refresh round and the refetch after a LiteLLM write open one (2026-12-09: the post-write invalidations of LiteLLM queries run in a round too, so the refetch bypasses the server cache); a first load and any other refetch never send it. A click also refreshes the server-rendered parts of the page. The button starts no collector run and no LiteLLM user sync (D-R3-3). **Minimum refresh interval (agent decision, 2026-11-17):** the server honours a bypass for one key at most once per 10 seconds per task; a `no-cache` request inside that time gets the entry that was just refreshed. Reason: the header is set by the client, so the button's own throttle is not a control, and without a server-side limit any signed-in user could turn each request into an upstream LiteLLM call (the same denial-of-service reasoning as `revalidateTag` below). Residual, accepted: the refetch after a write can show a value up to 10 seconds old when it lands on the other task; the UI has already shown the write response. ~~It never calls `revalidateTag`~~ *(superseded 2026-11-25, coordinator decision in the RF1 review, Q-W1: the generation key grew without bound)*: it never calls `revalidateTag` on a tag that holds rollups or any other range data, and never on a tag that the request chooses: any signed-in user could otherwise force a re-read of up to 90 days of rollups (cost, and a denial-of-service lever) (PERF-R). The one exception is the fixed, server-defined `sync-status` tag, expired (`{ expire: 0 }`) only by an honoured bypass, inside the 10-second per-task limit above; it holds one small item, and a new `lastRunAt` changes the rollup key, so a re-read of the rollups happens only when a collector run has written new ones.

  *Tests (unit RF1).*

  | Test | Proves |
  |---|---|
  | T-RF1 | The button is in the top bar for a global reader, a lead and a member; `aria-label="Refresh data"`; tooltip; 32px, and 44px below `md` |
  | T-RF2 | A click refetches every mounted query once and refreshes the page; ~~disabled~~ `aria-disabled` and `aria-busy` (clicks ignored, focus kept) and spinning while fetching, and the hidden status says "Refreshing…" then "Updated" *(amended 2026-11-25, U-W1)*; no spin under reduced motion; a keyboard e2e case (Enter, focus stays, the status appears; U-W2) |
  | T-RF3 | With `Cache-Control: no-cache`, `GET /api/sync-status` skips its cache; a second bypass for the same key within 10 seconds gets the entry just read |
  | T-RF4 | Without the header the route serves its cache; `private, no-store` and the `401` are unchanged |
  | T-RF5 | The rollup cache key includes the last sync run: a new run is read once; the same run is served from the cache |
  | T-RF6 | The refresh path never calls `revalidateTag` ~~(at all)~~ except `revalidateTag("sync-status", { expire: 0 })` in `lib/api/cached-reads.ts`, once per honoured bypass (at most once per 10 seconds per task); never `revalidatePath`, never the `rollups` tag, never a tag from the request *(amended 2026-11-25, Q-W1)* |

  *How RF1 builds it (agent decisions, 2026-11-25, unit RF1).*
  - ~~**The bypass is a new cache generation, not an invalidation.** … a generation number that is part of the sync-status cache key …~~ *(superseded 2026-11-25, coordinator decision in the RF1 review, Q-W1: each bypass left an entry that was never read again, up to about 8,640 a day per task under sustained clicks, and the module-level number split between the route and the server-rendered layer)*. **The bypass expires the fixed `sync-status` tag.** A bypass outside the 10 seconds calls `revalidateTag("sync-status", { expire: 0 })` in `lib/api/cached-reads.ts` and then reads, so the entry is replaced for ordinary reads too, in the route and in server-rendered reads alike (one Next data cache); inside the 10 seconds it serves the current entry with no DynamoDB read. The tag is a constant; nothing in the request picks it. The 10-second clock is per task, as the minimum interval above says.
  - **The button sends the header itself.** For a caller who sees the sync status, the click fetches the `["sync-status"]` query with `Cache-Control: no-cache` through `fetchApi`'s per-request header option, and invalidates every other query. `useSyncStatus` is unchanged. Reason: one request per round carries the header, and the hook's ordinary 5-minute refetch never does.
  - **The rollup key's run** is the sync status's `lastRunAt`, or `never-synced` when no sync item exists (Rule 20.9). Rollup reads therefore depend on a sync-status read: an error reading the sync status fails the rollup read too, by design, with no silent fallback (Rule 60.17; Q-W4, 2026-11-25).
  - ~~**The button cannot take focus while a query is fetching,** because it is disabled for that time (above). Its tooltip opens once the page's queries have settled. Accepted: the disabled state is also the click throttle.~~ *(superseded 2026-11-25, coordinator decision in the RF1 review, U-W1: the native `disabled` drops keyboard focus to the page and nothing is announced; WCAG 2.4.3 focus order and 4.1.3 status messages)*. **While fetching the button is `aria-disabled` with `aria-busy`, ignores clicks, keeps focus, and a visually hidden status says "Refreshing…" then "Updated".** The throttle stays the server's 10-second limit, plus the ignored clicks while busy.
- **Server prefetch** is piloted on the Overview only: the page reads through `lib/` (never `/api/*`), fills a per-request `QueryClient` and hands it to the client through `HydrationBoundary`. *(Superseded 2026-12-09, review B1, Rule 60.12/40.4: it is built as an awaited prefetch inside the section's `Suspense` boundary, in `OverviewPrefetch`; the section streams, the shell and `PageHeader` do not wait. See Decisions.)* *(2026-12-09, review WARN: the section is wrapped in `SectionBoundary`, ErrorBoundary + Suspense, Rule 40.4.)* Other pages follow only if the measured gain is clear (PERF-4).
  - *Decisions (agent, 2026-12-09, PERF-4):* the page prefetches both the range's query and its comparison period's, because `KpiRow` reads both (a single prefetch would leave the delta to a browser request). The prefetches are **awaited** inside the section's `Suspense` boundary (`OverviewPrefetch`, superseding 2026-12-09, review B1: the page shell and `PageHeader` return at once, only the section streams), not streamed pending: the client `QueryProvider` and the failed-read rule (a failed read is not dehydrated, so the client fetches as before) stay simple, and the read is one cached DynamoDB range read per period. Streaming the pending query stays a follow-up if the T-PF4-3 measurement shows the wait matters. The Overview's first paint is therefore server-prefetched: the hydrated entries carry the server's `dataUpdatedAt` and the 10-minute stale time, so they do not refetch on mount. The route and the page share `lib/api/overview-loader.ts`, which applies the session's scope per request (never cached, Rule 60.10).
  - *Measurement (T-PF4-3, agent decision 2026-12-09):* ~~not yet measured in a browser~~ *(superseded 2026-12-13 by the measurement result below)*. What PERF-0's baseline shows: the pilot removes the first-paint `/api/overview` round trip (warm median 67 ms, cold about 1 s at 50 accounts × 30 days, `temp/perf/baseline-2026-12-09.md`) and moves that wait into the server render of the Overview section, which sits in its own `Suspense` boundary with a `Skeleton` fallback (superseding 2026-12-09, review B1), so the shell does not wait. That is not yet a clear gain, so **no other page follows** until a browser first-paint run (`pnpm perf:baseline` plus a Playwright timing of `/dashboard` before and after) shows one; streaming the pending query instead of awaiting it is the first thing to try if the section's wait shows.
  - *Measurement result (T-PF4-3, agent, 2026-12-13):* local production builds on the large seed, Playwright headless, median of 7 loads per range, two rounds each, PERF-3 build (`5443333`) against the current build. **30-day range:** the first KPI shows in 375 to 568 ms with the prefetch against 983 to 1,029 ms without, and the first paint makes no `/api/overview` request (2 before). **90-day range:** no gain (1,011 to 1,020 ms against 967 to 1,007 ms); the wait there is the client render of the larger series, not the request. **Cost:** time to first byte rose from 29 to 44 ms to 130 to 141 ms, so `PageHeader` shows about 80 to 100 ms later (179 to 259 ms against 129 to 174 ms). Decision: the gain is clear only for the default 30-day range and costs the shell about 0.1 s, so **no other page follows yet**; the Overview keeps the prefetch. Streaming the pending query instead of awaiting it, which would remove the first-byte cost, is the next step if the pilot is widened.
- **Never cached, on any layer above the request:** authorization data (Rule 60.10), LiteLLM key metadata, users, spend logs and the audit log, any error, and any read made by a write path. **One exception:** the account list (`getAllAccountsCached`, the 1-hour server row above) is read from its cache on read and write paths alike, as the Phase 4R write routes already do through `lib/api/org-lookup.ts`. The account registry is organisational structure, not authorization data; its accepted residual risk is recorded in Data Model — *Access Patterns*.

**Client cache and the signed-in identity (unit FU1, 2026-12-09; agent decisions, Rule 00.3).**

- **FU1-D1 — the query client belongs to one identity.** Data cached in the
  browser for user A is never served to user B in the same tab, including
  through sign-out then sign-in. The root layout (`app/layout.tsx`) reads the
  Auth.js session (`auth()`) and mounts `<QueryProvider key={identityKey}>`,
  where `identityKey` is ~~the session's `oid`~~ *superseded 2026-12-14 (agent
  decision, fix after CI run 49059555576 on main):* the session's `oid` and its
  sorted, de-duplicated global roles joined with `|` (`<oid>|<role>|<role>`;
  reason: the local dev login keeps one `oid` across role choices, and a role
  change in one tab must not reuse data read under the previous role), or
  `"anon"` when there is no session or the read throws. *Accepted limit
  (agent decision, 2026-12-14):* the key holds only the session's global roles;
  a stored role grant or a lead or department scope that changes while the tab
  stays open keeps the same key, so data read under the old grants can paint
  for the same person until its `staleTime` passes. Accepted because it is the
  same person and the server re-checks scope on every request (Access Control —
  *Enforcement*). A different key remounts the provider, so a
  new `QueryClient` is created and the old one, with every entry, is
  dropped. Reason: sign-out and sign-in are server actions that redirect,
  which Next performs as a client-side navigation; the root layout and its
  `QueryClient` survive it, so entries cached for A (the command menu's
  organisation units, `/api/litellm/me`, rollups) would paint for B until
  their `staleTime`/`gcTime` passed (*Additions*, PERF-2), and a Lead's team
  names would reach a member (Access Control — *Enforcement*, scope filtering
  after the cache read; Rule 60.10). Keying also covers a sign-in as another
  user with no sign-out and a session that expired and was replaced. **Chosen
  over `queryClient.clear()` on sign-out** because that needs a hook into
  every exit path (the server action, session expiry, a second tab, the
  master user) and misses a switch that never passes through sign-out; the key
  is a pure function of the session. **Where:** the root layout, not
  `app/dashboard/layout.tsx`, because `/account` and `/no-access` sit outside
  the dashboard layout and `/sign-in` must also drop A's data before B's
  first paint. **Cost:** `auth()` in the root layout makes every route
  dynamic; every page already is (dashboard, account and no-access read the
  session, `/sign-in` is `force-dynamic`), and with the JWT session
  strategy `auth()` decodes the cookie with no network call. A failing read
  falls back to `"anon"`, a key that differs from every user's, so a failure
  can only discard the cache, never share it; the error is recorded on the
  active span (Rule 60.17). The key stays in the page's own flight payload
  and is the viewer's own `oid`, already in their session. The Next data
  cache is untouched: it never holds per-user data (Rule 60.10).
- **Not cached in browser storage** stays as above; nothing here adds a
  second client cache.

| Test | Proves |
|---|---|
| T-FU1-1 | **Security.** Data cached for user A is not served after the identity switches to user B in the same tab. A component test of the provider and the root layout seam: with `identityKey` A a query resolves and is cached; re-rendered with key B the same query key starts as pending (a new fetch, no A data on screen), and A's data is not in B's client; `"anon"` (sign-out) also starts empty; switching back to A does not restore A's entries. An e2e row, run alone in the e2e lock (`sign-in-role-choice`, the sign-out then sign-in specs): after sign-out and sign-in as a different role in one tab, the command menu shows no entry of the first user |


## Performance Patterns

### Suspense Boundaries (Non-Blocking Loads)

Each dashboard section loads independently. A slow chart does not block KPI cards:

```
┌──────────────────────────────────────────────┐
│ Header + DateRangePicker (instant)            │
├───────────┬───────────┬───────────┬──────────┤
│ <Suspense> │ <Suspense> │ <Suspense> │ <Suspense>│
│ MetricCard │ MetricCard │ MetricCard │ MetricCard│
├───────────┴───────────┴───────────┴──────────┤
│ <Suspense>                                    │
│ CostTrendChart (dynamic, ssr: false)          │
├──────────────────────┬───────────────────────┤
│ <Suspense>            │ <Suspense>             │
│ TopDepartments        │ ModelBreakdown         │
├──────────────────────┴───────────────────────┤
│ <Suspense>                                    │
│ UsageTable (paginated, 20 rows default)       │
└──────────────────────────────────────────────┘
```

The diagram shows the loading pattern, not the exact arrangement. The Overview
arrangement (five KPI cards, then the 8 + 4 panel rows) is in *Layout —
Structure*.

### Patterns to Follow

- **Section data (Phase 4.1, adopted 2026-11-03):** a section's component reads its TanStack Query through `lib/query/section-data.ts` and draws its own Skeleton while pending; a failed query throws to the section's `SectionBoundary` (Suspense + error boundary), which resets when the date range changes or after any successful Retry. `<Suspense>` remains the fallback for lazy chart chunks. Later pages follow the same pattern.

| Problem | Pattern |
|---|---|
| **Rendering huge datasets** | TanStack Table with pagination (default 20 rows) + server-side `limit` param in Zod query schemas |
| **SSR chart hydration errors** | Lazy-load Recharts with `next/dynamic` + `ssr: false` — charts render client-only |
| **Too many API calls** | TanStack Query deduplication + staleTime (5-10min) + Next.js server cache (1hr) + nuqs prevents refetch on URL change |
| **Giant client-side bundles** | `next/dynamic` for charts + code splitting per route + tree-shakeable libraries (date-fns, Lucide) |
| **Global state everywhere** | No Redux/Zustand — server state in TanStack Query, URL state in nuqs, local state in useState |
| **Non-responsive charts** | Recharts `ResponsiveContainer` wrapping every chart + Tailwind container queries for card layout |
| **Blocking dashboard loads** | React Suspense boundaries per section — each section loads independently with skeleton fallbacks |

## Git Hooks

Pre-commit (Husky + lint-staged + gitleaks):
1. **lint-staged** — ESLint fix + Prettier format on staged files only
2. **gitleaks** — scans staged changes for secrets (AWS keys, `AUTH_SECRET`, `AUTH_*_SECRET`, tokens)

Pre-push:
- `tsc --noEmit` — TypeScript type check catches type errors before PR

## Style: Light Mode

Selected for enterprise SaaS analytics dashboards — clean, high-contrast, print-friendly.

- **Mode support:** Light primary
- **Performance:** Excellent
- **Accessibility:** WCAG AAA target for key text; muted/secondary text meets AA (4.5:1) on every surface it sits on
- **Key effects:** Neutral surfaces separated by 1px borders (no shadows on cards or tables; a soft shadow only on overlays), one accent colour reserved for the primary action, active states and status, high readability, visible focus states (agent decision, 2026-11-16: compact workspace — an internal tool reads as a tool when chrome recedes; user direction 2026-11-15)

## Color Palette

| Role | Hex | CSS Variable | Usage |
|------|-----|-------------|-------|
| Primary | `#4F46E5` | `--color-primary` | Navigation active states, primary buttons |
| On Primary | `#FFFFFF` | `--color-on-primary` | Text on primary color |
| Secondary | `#F1F5F9` | `--color-secondary` | Neutral secondary buttons and `secondary` badge, foreground text `#0F172A` (16.30:1) (agent decision, 2026-11-16: a second saturated indigo competed with the primary) |
| Link | `#4338CA` | `--color-link` | Text links (the former secondary role): 7.90:1 on `#FFFFFF`, ≥7.4:1 on `#F8FAFC` (agent decision, 2026-11-16) |
| Accent/CTA | `#D97706` | `--color-accent` | Warnings, highlights, cost alerts |
| Background | `#F8FAFC` | `--color-background` | Page background (neutral canvas) (agent decision, 2026-11-16: the indigo-tinted canvas read as a template) |
| Foreground | `#0F172A` | `--color-foreground` | Primary text |
| Muted foreground | `#566880` | `--color-muted-foreground` | Placeholders, muted text |
| Muted | `#F1F5F9` | `--color-muted` | Muted surfaces (subtle fills, tracks, hover) — distinct from Border (agent decision, 2026-11-16: muted equal to border made fills look like rules) |
| Border | `#E2E8F0` | `--color-border` | Card borders, dividers |
| Destructive | `#BE123C` | `--color-destructive` | Error states, high cost alerts, `destructive` badge and button (white text): 6.29:1 on `#FFFFFF`, 6.01:1 on `#F8FAFC` (changed 2026-11-15, below; canvas ratio recomputed 2026-11-16 for the neutral canvas) |
| Success | `#059669` | `--color-success` | Positive trends, low cost indicators |
| Input | `#8391A7` | `--color-input` | Boundary of inputs, selects and switch tracks: 3.19:1 on `#FFFFFF` (WCAG 1.4.11) (agent decision, 2026-11-16) |
| Success text | `#047857` | `--color-success-text` | Success as text (5.48:1 on `#FFFFFF`); `--color-success` stays for icons (3.77:1 ≥ 3:1) (agent decision, 2026-11-16) |
| Primary subtle | `#EEF2FF` | `--color-primary-subtle` | Range band, selected-row tint (agent decision, 2026-11-16) |
| Ring | `rgba(79,70,229,0.35)` | `--color-ring` | Input focus glow (decorative; not the keyboard focus indicator) |
| Focus ring | `#4F46E5` | `--color-focus-ring` | Keyboard focus indicator: 6.29:1 on `#FFFFFF`, 6.01:1 on `#F8FAFC`, 5.74:1 on `#F1F5F9`. Landed with the compact refresh (agent decision, 2026-11-16: brought forward from Phase 5; `globals-contrast.test.ts` enforces it) |

**Muted foreground (changed 2026-10-29).** Raised from `#94A3B8` (2.0–2.6:1) to `#566880` so muted text meets WCAG AA 4.5:1 on card, background, muted, accent and sidebar surfaces (lowest: 4.62:1 on Muted `#E2E8F0`). `apps/dashboard/app/globals-contrast.test.ts` enforces it. The vendored `docs/design-system/` previews still show the old value; this table wins.

**Destructive and secondary (changed 2026-11-15; orchestrator, user delegated; WCAG 2.2 SC 1.4.3).** `--color-destructive` `#E11D48` (4.70:1 on `#FFFFFF`, 4.39:1 on `#F5F7FF`) and `--color-secondary` `#6366F1` (4.47:1 on `#FFFFFF`, 4.18:1 on `#F5F7FF`) failed AA 4.5:1 as text on the canvas and, for the secondary badge, as a fill behind white text. They become rose-700 `#BE123C` (6.29:1 on `#FFFFFF`, 5.88:1 on `#F5F7FF`, 5.10:1 on Muted `#E2E8F0`) and indigo-700 `#4338CA` (7.90:1 on `#FFFFFF`, 7.39:1 on `#F5F7FF`), which stays distinct from `--color-primary` `#4F46E5`. Their `-foreground` tokens stay `#FFFFFF`. `apps/dashboard/app/globals-contrast.test.ts` enforces 4.5:1 for both tokens against `#FFFFFF` and `--color-background`.

**Known divergence (pre-existing, Phase 1).** The table lists Accent/CTA `#D97706` as `--color-accent`, but `apps/dashboard/app/globals.css` defines `#D97706` as `--color-warning` and sets `--color-accent` to `#EEF2FF` (shadcn's neutral interactive surface). This spec does not resolve it; a follow-up decision should ratify one mapping and update either this table or the code.

**Compact refresh (agent decision, 2026-11-16).** `--color-accent` becomes the neutral `#F1F5F9` (shadcn's hover/focus surface), `--color-sidebar-accent` `#F1F5F9`, and `--color-sidebar-ring` the opaque `#4F46E5`. Muted foreground `#566880` still meets 4.5:1 on every surface (lowest 5.20:1 on Muted `#F1F5F9`). The `--color-avatar-*` family stays defined but tables render neutral avatars (*Avatar Colors*).

### Chart Colors (Per Model)

Each Bedrock model gets a consistent color across all charts:

| Model | Color | Hex |
|-------|-------|-----|
| Claude Opus | Deep purple | `#7C3AED` |
| Claude Sonnet | Blue | `#3B82F6` |
| Claude Haiku | Teal | `#0D9488` (was `#14B8A6`; changed 2026-12-08, unit P5A, for 3:1 on the card) |
| Other models | Amber | `#D97706` |

**Non-model cost.** Bedrock charges that are not model token usage (Data Model spec — *Non-Model Charges*) use one dedicated semantic token, `--color-cost-non-model`, never a model token and never the `other` amber. Its value is `--color-cost-non-model: var(--color-foreground)` (slate `#0F172A`), chosen in Phase 3.1a: about 17.9:1 against the white card, so it passes WCAG 1.4.11's 3:1 non-text contrast minimum for chart series, and its neutral hue stays distinct from the purple, blue, teal and amber model series. It introduces no new raw hex; components reference the token only (Rule 40.2). Phase 5 may swap in a lighter neutral alias only if that alias still passes 3:1 against the card.

### Chart Colors (Per Team)

`CostTrendChart groupBy="team"` (Department Detail — "Cost over time: stacked area by team") colours each team series from a dedicated categorical palette, `--color-team-1` … `--color-team-8`, assigned in first-seen order and cycling after eight (adopted 2026-11-03). Teams are an open set, so colour alone never identifies a team: the legend, tooltip and the chart's screen-reader data table carry the team name (UX Standards — *Accessible colors*).

| Token | Hex |
|-------|-----|
| `--color-team-1` | `#0E7490` |
| `--color-team-2` | `#C2410C` |
| `--color-team-3` | `#4D7C0F` |
| `--color-team-4` | `#BE185D` |
| `--color-team-5` | `#0369A1` |
| `--color-team-6` | `#A16207` |
| `--color-team-7` | `#A21CAF` |
| `--color-team-8` | `#78716C` |

Every team token passes WCAG 1.4.11's 3:1 non-text minimum against the card (lowest: `--color-team-8`, 4.80:1). No team token reuses the value of a model token, `--color-cost-non-model`, `--color-primary`, `--color-success` or `--color-destructive`. A team series never uses a model token and a model series never uses a team token (Rule 40.2). Values are defined once in `apps/dashboard/app/globals.css`; components reference the tokens only. `apps/dashboard/app/globals-contrast.test.ts` enforces contrast and distinctness.

The same palette colours the LiteLLM team series of the Organisation spend chart (unit OC1, 2026-11-26): `--color-team-1` … `--color-team-7` for the seven largest teams of the range, largest first, and `--color-team-8` for "Other teams". A single total series takes the primary token, as `DailyCostBarChart` does.

### Chart Colors (Per LiteLLM model name)

The Organisation spend chart's *By model* breakdown (unit OC3, 2026-11-26;
user: "By model name") colours each LiteLLM model name from its own
categorical palette, `--color-llm-model-1` … `--color-llm-model-8`,
assigned in the order of the range's spend (ties by name), with
`--color-llm-model-other` for "Other models". The order does not depend on
the *Metric* or *Bucket size* switch, so a switch never repaints a model.
Model names are an open set, so colour alone never identifies one: the
legend, the tooltip and the table view carry the name.

| Token | Hex |
|-------|-----|
| `--color-llm-model-1` | `#1D6FD1` |
| `--color-llm-model-2` | `#D1541A` |
| `--color-llm-model-3` | `#0F8A66` |
| `--color-llm-model-4` | `#A87400` |
| `--color-llm-model-5` | `#C94F86` |
| `--color-llm-model-6` | `#2F7D1A` |
| `--color-llm-model-7` | `#6250D6` |
| `--color-llm-model-8` | `#CF3B3A` |
| `--color-llm-model-other` | `#6B7280` |

Every token passes WCAG 1.4.11's 3:1 non-text minimum against the card
(lowest: `--color-llm-model-4`, 4.07:1). No token reuses the value of a
model, team, `--color-cost-non-model`, `--color-primary`,
`--color-success`, `--color-warning` or `--color-destructive` token. A
model-name series never uses a model-family token or a team token, and
neither of those uses a model-name token (Rule 40.2): a model-family
colour means a canonical Bedrock family (Data Model — *Model ID
Normalization*), which a LiteLLM name is not mapped to. Adjacent slots
were checked for colour-blind and normal-vision separation (agent
decision, 2026-11-26); the closest pair (slots 3 and 4) relies on the gap
between stacked segments, the legend and the table view as a second
encoding. Values are defined once in `apps/dashboard/app/globals.css`.

| Test | Proves |
|---|---|
| T-OC18 | The nine tokens exist with these values, each at least 3:1 on the card, none equal to a model, team, cost, primary, success, warning or destructive token |

### Avatar Colors (Per User)

From the compact refresh, avatars in tables are neutral (20px, `--color-muted` fill, foreground initials) because the colour carried no information (agent decision, 2026-11-16). The palette below is kept for non-table uses until a later clean-up. `UserAvatar` (Team Detail users table, Phase 4.6; reused on Users, Phase 4.8) previously filled each initials avatar from a dedicated palette, `--color-avatar-1` … `--color-avatar-8`, chosen by a stable hash of the user id so the same user always gets the same colour (adopted 2026-11-06). The initials are white; every fill meets 4.5:1 against white. Avatars are decorative (`aria-hidden`): the user id is always shown as text beside them, so colour never identifies a user. `apps/dashboard/app/globals-contrast.test.ts` enforces the 4.5:1 contrast and the distinctness from the other families. This family is distinct from the model, team and non-model tokens and never stands in for them (Rule 40.2).

| Token | Hex |
|-------|-----|
| `--color-avatar-1` | `#B91C1C` |
| `--color-avatar-2` | `#1D4ED8` |
| `--color-avatar-3` | `#047857` |
| `--color-avatar-4` | `#6D28D9` |
| `--color-avatar-5` | `#B45309` |
| `--color-avatar-6` | `#0F766E` |
| `--color-avatar-7` | `#4338CA` |
| `--color-avatar-8` | `#9F1239` |

## Typography

| Role | Font | Weight | Usage |
|------|------|--------|-------|
| Headings | Space Grotesk | 600-700 | Page titles, section headers, card titles |
| Body | Space Grotesk | 300-500 | Paragraphs, labels, descriptions |
| Data/Numbers | JetBrains Mono | 400-600 | Table cells, chart labels, token counts, costs, KPI values |

**Self-hosted fonts (decided 2026-11-06):** both families ship as npm packages (`@fontsource-variable/space-grotesk`, `@fontsource-variable/jetbrains-mono`, SIL Open Font License) and load through `next/font/local` in `apps/dashboard/app/layout.tsx`, exposed as the existing `--font-space-grotesk` / `--font-jetbrains-mono` CSS variables. Load the `latin` `wght`-axis woff2 file of each package (the variable weight axis covers the weights above), with `display: "swap"`, matching the previous `next/font/google` subset. The build makes no network request for fonts; a build-time Google Fonts fetch made CI's `build` job fail intermittently.

- **Compact scale (agent decision, 2026-11-16: user direction 2026-11-15, "more compact, professional"; reference band of internal admin products):**

  | Role | Size / line height | Token or utility |
  |---|---|---|
  | Dashboard body, sidebar, controls | 14 / 20 | `text-sm` on the dashboard content root |
  | Table cells, key–value values | 13 / 20 | `--text-cell` |
  | Secondary, helper, labels, table headers, nav group labels | 12 / 16 | `text-xs` |
  | Card title | 14 / 20 semibold | `text-sm` |
  | Section title (`h2` in a Panel) | 16 / 24 semibold | `text-base` |
  | Top-bar page title (`h1`) | 16 / 24 semibold | `text-base` |
  | Entity title (`h2` in `PageHeader`) | 20 / 28 semibold | `text-xl` |
  | KPI value | 20 / 28 semibold, JetBrains Mono, tabular | `--text-kpi` |
  | Inputs | 16 below `md` (no iOS zoom), 14 from `md` | `text-base md:text-sm` |
- **Base:** the root stays 16px (rem and touch sizes are stable); the public pages (`/`, sign-in, no-access, account setup) keep a 16px body.
- **Line height:** as in the table; 1.2–1.4 for headings.
- One heading style per level: the `Panel` component owns section titles; no page sets its own heading size.
- **Number formatting:** Tabular/monospaced figures for data columns (JetBrains Mono handles this natively)

## Layout

### Breakpoints

| Name | Width | Layout |
|------|-------|--------|
| Mobile | 375px | Single column, collapsible sidebar |
| Tablet | 768px | Single-column sections, KPI cards two across, sidebar overlay |
| Desktop | 1024px | Full sidebar + fluid content; 12-column panel grid (Overview) |
| Wide | 1440px | Full sidebar + fluid content with 32px gutters; Overview KPI cards five across |

### Structure

```
+----------------+--------------------------------------------------------+
| Brand          | Top bar: h1 page title · sync | 7D 30D 90D · ⌘K · next sync · user
+----------------+--------------------------------------------------------+
| USAGE          | PageHeader: breadcrumb (detail) · entity title · actions |
|  Overview      |             one-line description                         |
|  Ranking       |             tabs (peer views)                            |
|  Cost by dept. | Toolbar: search · filters · ⟶ columns · export           |
|  Cost by team  | Panels (cards, charts, tables)                           |
|  Cost by serv. |                                                          |
|  Cost by user  |                                                          |
|  My usage      |                                                          |
| MANAGEMENT     |                                                          |
|  Team          |                                                          |
|  Organisation  |                                                          |
|  Users         |                                                          |
|  Audit         |                                                          |
| ADMINISTRATION |                                                          |
|  Settings      |                                                          |
|            [⇤] |                                                          |
+----------------+--------------------------------------------------------+
```
(agent decision, 2026-11-16: compact workspace; groups and items amended the same day by the mock-up review, decided 2026-11-16, user — *Navigation (Sidebar)*. The diagram shows an `internal-admin`; other roles see fewer items.)

- Brand (logo + product name) sits at the top of the sidebar. There is no organisation line (user, 2026-11-26: 'no need that text'; unit FX2; superseded: logo + product + org name). It is not in a
  full-width header; it collapses to the mark when the rail collapses. The
  product name shown is **LLM Usage Lens**.

  | Test | Proves |
  |---|---|
  | T-FX11 | The sidebar brand shows the product name only, expanded and in the mobile sheet; a config file that sets `display.orgName` still loads |
- Top bar lives **inside** the content area, to the right of the sidebar. The
  active page title and its sync-status badge read as one unit on the left; the
  global `DateRangePicker`, command menu, sync countdown, and user menu sit on
  the right. The date filter lives here — not in a content-area band — so it
  reads as a single global control across every page (the earlier "Page Header +
  Date Range Filter" content band was dropped in favour of the top-bar toggle).
- Top bar responsiveness (decided 2026-10-29; amended 2026-11-16): below `md` (768) it wraps to exactly two rows — trigger, page title, sync icon, search icon and user menu, then the date range; from `md` up it is one row whose bottom border aligns with the sidebar header *(amended 2026-12-08, unit RV1 part 2b, D4; supersedes "one row from `md`"; agent decision under RV-D3, "header actions wrap under the title" [reason: at 768 with the sidebar open the content is about 496px and the global controls alone need about 450px, so one row either cut the title or put the date picker over the sync badge]: from `md` up the bar is one row while the title and the controls fit; when they do not, the controls move to a second row under the title — the title is never cut and nothing overlaps or is hidden; the border alignment applies to the one-row bar)*. The sync-status badge and sync countdown show icon-only below `lg` (1024) and icon + text from `lg`; the command-menu trigger is icon-only below 1440 and shows its "Search…" label and ⌘K hint from 1440 (agent decision, 2026-11-16: a third header row cost 15% of a phone viewport). Compact forms keep their full meaning in `aria-label` and
  `title` (the search trigger also carries `aria-keyshortcuts`); nothing in the
  top bar is hidden from `md` up. Thresholds from `md` up use only the
  breakpoints below (Rule 40.6); below `md`, where the bar may wrap, the
  countdown is hidden under Tailwind's `sm` (640).
- Sync badges by role (decided 2026-11-16, user): `SyncStatusBadge` and
  `SyncCountdown` render only for callers who see the **Usage** group (they
  describe the organisation-level cost pipeline); for a team lead and a user
  they are absent. The `DateRangePicker` stays for every role, including on
  *My usage* and *Team*, because spend is per period.
- Page title is the descriptive heading (e.g. "Cost overview"), not the short
  sidebar label ("Overview").
- Sidebar: 224px (`14rem`), collapsible to a 48px icon rail, persistent on desktop, overlay sheet on mobile; nav is grouped **Usage**, **Management**, **Administration** (Settings lives in Administration, last, at the bottom of the side panel; amended 2026-11-16, user: **Management** replaces **Gateway** — *Navigation (Sidebar)*); the footer holds only the collapse icon button (accessible name "Collapse" / "Expand"). Items are 32px with 16px icons; the active item is a neutral fill with a 2px `--color-sidebar-primary` indicator and `aria-current="page"`. A group renders only when it has an item for the caller and an item renders only when its route serves the caller ("hidden, never dead"); the filter runs on the server per request (Rule 60.10) and the sidebar, `PageTitle` and `CommandMenu` share it (agent decision, 2026-11-16: groups by audience — look vs manage). The filter only mirrors the server's authorization: every hidden item's route returns the same `404` as a missing page from the policy module (Rule 10.3; Access Control — *Navigation and landing by role*); hiding a link is never the control.
- Content area: **fluid** (decided 2026-11-11, user direction; replaces the
  earlier 1280px centred column). It fills the inset beside the sidebar at
  every breakpoint, with no page-level max-width: the content container is as
  wide as the inset. Gutters (the container's padding) are 16px below `md`,
  24px from `md` and 32px from 1440. 1440 is a project breakpoint, not
  Tailwind's `2xl`; write it in rem (`min-[90rem]:`), never as
  `min-[1440px]:` — Tailwind orders a px variant before the rem-based `md`
  and `lg` rules, so those override it.
- Readable measure: the content limits line length, not the page.
  `EmptyState` description text, the Settings forms and standalone paragraphs
  keep `max-w-[72ch]`; dialogs keep their shadcn width; cards, charts and
  tables take the full width of their grid cell.
- Panel grid (data-dense dashboard): from `lg` (1024) the Overview sections
  sit on a 12-column grid with a 16px gap; below `lg` they stack in one
  column. Cost trend spans 8 columns and model distribution 4; top
  departments spans 8 and sync status 4. Other pages keep their current
  section layout inside the fluid content area until a later amendment names
  them.
- KPI rows: the Overview KPI row (five cards) shows one across at 375, two from `md`, three from `lg` and five from 1440. Any other KPI row shows one across below `md`, then all its cards in one row. A KPI card shows a 12px label, one 20px value with its delta inline, and at most two 12px footnote lines; cards align to the top, not to the tallest card. Rows are count-agnostic so a later unit can add or hide a card (agent decision, 2026-11-16: the stretched first card made four cards 70% empty).
- Panels and density (amended 2026-11-16): every section, tables included, sits in a `Panel` — card background, 1px `--color-border` border, `--radius-card` (8px), **no shadow**, 16px padding, a title row (section `h2`, optional one-line description, actions right). A table inside a Panel renders flush (no second border). KPI cards use 12px vertical and 16px horizontal padding. Controls are 32px (`--spacing-control`) on pointer-fine screens; table header rows 32px, body rows 36px (40px with an avatar or action buttons); spacing on a 4px grid, 24px between Panels in a column, 16px in the Overview grid. Overlays (popover, menu, dialog, sheet) are the only surfaces with a shadow (`--shadow-overlay`). Radius: 8px surfaces, 6px controls, full only for status pills, avatars and switches (agent decision, 2026-11-16: compact, restrained scale requested by the user).
- Page frame (agent decision, 2026-11-16): the top bar carries only global controls and the page `h1`. Every dashboard page starts with a `PageHeader`: breadcrumb on detail pages (first crumb links to the list with the date range carried), the entity title as `h2` on detail pages, a one-line description (13px muted, ≤72ch), page actions on the right (at most one filled primary button per view; others outline or ghost, 32px), an optional tabs strip and the page toolbar. On a page whose content the caller's scope narrows, a `ScopeLine` sits under the description and states the scope ("Showing teams you lead: Platform, Checkout"), so a filtered page never looks empty or complete by accident (decided 2026-11-16, user); it lists the in-scope names only and is omitted for callers who see everything. Toolbars are one row: search, filters, then view controls (Columns) and Export on the right.
- Tabs vs secondary navigation (agent decision, 2026-11-16; amended 2026-11-16, user): tabs only for 2–6 peer views of one object, with the active tab in the URL; a tab a caller cannot use is not rendered. Two kinds share the one `Tabs` component (`components/ui/tabs.tsx`, never a second one): **view tabs** switch a view inside one route with nuqs state (Ranking dimensions; the Team page's *Members*, *Budgets*, *Keys*), and **route tabs** are links, one route per tab, with `aria-current="page"` on the active one (the Settings tabs and the second tab row inside Settings → Access and Settings → LiteLLM, *Settings Page*). Both use the *Control Patterns* tab style; a second row is the same strip at 32px under the first. The LiteLLM page's tab row is gone: its views are the **Management** sidebar items, each its own route (*Navigation (Sidebar)*). The earlier vertical Settings secondary navigation is superseded by the Settings route tabs.
- Chart height does not grow with width: a chart panel keeps a fixed height
  (240–360px), so a wide screen adds data width, not empty height.
- Spacing: 4px/8px grid system

## Page Architecture

### Navigation (Sidebar)

Nav is grouped: **Usage** (Overview, the per-dimension breakdowns and, last, My usage), **Management** (team, organisation, user and audit views) and **Administration** (Settings) (agent decision, 2026-11-16: replaces Main / Attribution and the footer Settings entry; groups by audience; amended 2026-11-16, user, from the mock-up review: **Management** replaces **Gateway** and the single LiteLLM item, and the LiteLLM page's tabs become Management items, each its own route; amended 2026-11-17, user, from the B1 screenshot review: **My usage sits in the Usage group, last**, not in Management — it is a usage view. It is the one Usage item every signed-in caller sees, so for a lead or a user the Usage group holds only My usage (*superseded 2026-11-17, user, management improvements D7: a lead with a live admin scope also sees Team usage, so its Usage group is My usage and Team usage; a user's is My usage only*); the organisation-level Usage items stay global-reader only; **amended 2026-11-17, user (management improvements, D1; *Management improvements* below):** the order is Usage — Overview, My usage, Team usage, Ranking, Cost by department, Cost by team, Cost by service, Cost by user — and Management — Users, Team, LiteLLM, Audit. My usage is second, no longer last; **Team usage** is new (D7); Organisation is no longer a sidebar item but the first tab of Management → LiteLLM (D2, agent decision under D1). Who sees each existing item does not change; Team usage is shown to a caller with a live admin scope and to every global reader (D7; MI-D7, coordinator decision, 2026-11-17)). Each item carries a short rail label and a descriptive page title shown in the top bar. Which roles see each item is in Access Control — *Navigation and landing by role*; an item the caller may not see is absent, never disabled, and its route returns the same `404` as a missing page (Rule 10.3).

**Unique labels (agent decision, 2026-11-16: "Teams" and "Users" appeared twice in one sidebar; parallel "Cost by …" labels for every breakdown in a group is the common pattern and keeps each label unique).** The four Usage breakdown items read "Cost by department", "Cost by team", "Cost by service", "Cost by user"; their page titles (`h1`) follow. Routes, nuqs names and query keys are unchanged.

| Group | Item (rail label) | Page title | Route | Description |
|-------|-------------------|------------|-------|-------------|
| Usage | Overview | Cost overview | `/dashboard` | KPI cards, cost trend chart, top consumers |
| Usage | My usage | My usage | `/dashboard/me` | The caller's own usage (*Management pages*); every signed-in role; second in the group (2026-11-17, user, D1; supersedes "last in the group") |
| Usage | Team usage | Team usage | `/dashboard/team-usage` | The LiteLLM-reported spend of the teams the caller may open — its admin scope, or every team for a global reader (*Management pages* — *Team usage*); a caller with a live team or department admin scope (its teams) and every global reader — admin, org-admin, auditor read-only — for any team (coordinator decision, 2026-11-17, under the user's delegation; Access Control — MI-D7); absent for a user; third in the group (2026-11-17, user, D7) *Hidden until M2 lands the page (`TEAM_USAGE_ROUTE = false`, 2026-11-18).* Superseded: `TEAM_USAGE_ROUTE = true`; shown per `teamUsage` (M2 merge, 2026-11-18). |
| Usage | Ranking | Cost ranking | `/dashboard/ranking` | Leaderboard with tabs + model filter |
| Usage | Cost by department | Cost by department | `/dashboard/departments` | Departments table (cost, change, tokens, teams, top model) linking to detail (agent decision, 2026-11-16: consistent with the other breakdowns; the three-card grid left most of the canvas empty) |
| — | Department Detail | Cost by department | `/dashboard/departments/[id]` | Teams breakdown, cost over time (drill-down, no rail item); `PageHeader` breadcrumb "Departments / <name>" (agent decision, 2026-11-16) |
| Usage | Cost by team | Cost by team | `/dashboard/teams` | Teams list, filterable by department |
| — | Team Detail | Cost by team | `/dashboard/teams/[id]` | Services + users breakdown (drill-down, no rail item); `PageHeader` breadcrumb "Teams / <name>" (agent decision, 2026-11-16) |
| Usage | Cost by service | Cost by service | `/dashboard/services` | All services across all accounts |
| Usage | Cost by user | Cost by user | `/dashboard/users` | All users across all accounts |
| Management | Users | Users | `/dashboard/manage/users` | The app's people list with **Add user**, and the user search (*Management pages* — *Users*; 2026-11-17, D15; first in the group, D1) |
| Management | Team | Team management | `/dashboard/manage/team` | One page for a team's management, with **New team** for admin and org-admin (*Management pages*; the team spend moved to Team usage, D7; page title changed from "Team usage & management" 2026-11-17, agent decision: the page no longer shows usage) |
| Management | LiteLLM | LiteLLM | `/dashboard/manage/litellm/<tab>` | Route tabs *Organisation*, *LiteLLM teams*, *LiteLLM users* (*Management pages* — *LiteLLM area*; 2026-11-17, D2, agent decision under the user's order D1). Replaces the Organisation item (`/dashboard/manage/organisation`, now a redirect) |
| Management | Audit | Audit log | `/dashboard/manage/audit` | One audit page with a source filter, App · Gateway (*Management pages*) |
| Administration | Settings | Settings | `/dashboard/settings` | Admin area with route tabs: AWS accounts, Sync and data, LiteLLM, Access (*Settings Page*) |

| — | Account | Account | `/dashboard/account` | The caller's sign-in method; for password users, the own password change form (from the user menu, no rail item; added 2026-11-15, Access Control D30) |

**Routes and redirects (agent decision, 2026-11-16: `/dashboard/me` is the route 4R.5 already names; the other Management items share one `/dashboard/manage/` prefix so they never collide with the Usage routes `/dashboard/teams` and `/dashboard/users`, and the prefix names the group rather than LiteLLM because the Team and Audit pages compose app and gateway data).** Every existing URL keeps working through a redirect (`redirect()` in the page, presentation only): `/dashboard/litellm` → the caller's landing page; `/dashboard/litellm?tab=my-usage|team|organisation|users|audit` → the matching Management route (other query parameters carried); the Settings audit entry (`/dashboard/settings?section=audit` and `/dashboard/settings/audit`) → `/dashboard/manage/audit`. A redirect target the caller may not see returns the same `404` as a missing page. The earlier note that no `/dashboard/audit` route exists is superseded; there is still no `/dashboard/audit`. **Added 2026-11-17 (D3, unit M1):** `/dashboard/manage/organisation` → `/dashboard/manage/litellm/organisation`; `/dashboard/litellm?tab=organisation` → `/dashboard/manage/litellm/organisation` (supersedes its B2-3 target); `/dashboard/settings/litellm/team-links` → `/dashboard/manage/litellm/teams`; `/dashboard/settings/litellm/users` → `/dashboard/manage/litellm/users`. Each is a server redirect that keeps the query string; a target the caller may not see returns the missing-page `404` there. `/dashboard/litellm?tab=users` still lands on `/dashboard/manage/users`. *Old hash links (agent decision, 2026-11-18, unit M1: the A2 rule that an old `#<section>` link lands on its route, so a bookmark keeps working):* `#team-links` and `#users` on `/dashboard/settings` or `/dashboard/settings/litellm` land on `/dashboard/manage/litellm/teams` and `/dashboard/manage/litellm/users`; a caller who may not see the target gets its missing-page `404`.

### Overview Page

KPI metric cards:
- Total Cost (with trend arrow vs previous period)
- Total Tokens (input + output combined)
- Total Invocations
- Most Used Model
- Active Accounts

Charts:
- Cost trend: stacked area chart by model (last 30 days)
- Top 5 departments by cost: horizontal bar chart
- Model distribution: donut chart
- Sync status indicator with last update time and countdown to next run
- Non-model cost (data from Phase 3.1a; built in Phase 4.1): Total Cost shows a model / non-model split, recurring categories carry a "recurring" indicator, non-model cost is its own series in the cost trend and model distribution charts, and totals carry the "Bedrock service charges only" scope note (Data Model spec — *Dashboard impact (v1)*).

### Ranking Page

```
PageHeader tabs: [Departments] [Teams] [Services] [Users]      (nuqs `tab`)
Toolbar:         [Search by name] [Model: All models v]  ⟶  [Columns] [Export CSV]
```
Date stays in the top bar. Numeric columns are right-aligned in JetBrains Mono with tabular figures (agent decision, 2026-11-16: one toolbar row instead of three; numbers compare down a column).

A tab change pushes a history entry (nuqs `history: "push"` on `tab`), so Back steps to the previous tab, as the Team page's view tabs do; the model filter keeps replacing its entry (user, 2026-12-09, unit RTH1).

Sortable data table columns:
- Rank (with medal icons for top 3)
- Name
- Cost ($)
- Input Tokens
- Output Tokens
- Invocations
- % of Total
- Trend (sparkline or arrow vs previous period)

### Department Detail Page

- `PageHeader`: breadcrumb, department name (`h2`), the "Bedrock service charges only" scope note; KPI row with total cost, tokens and invocations, and the previous-period comparison as a compact strip in the same row (agent decision, 2026-11-16: the separate comparison block repeated the KPIs)
- Teams breakdown table (sortable). Each team name links to that team's detail page (`/dashboard/teams/<id>`) and keeps the current date range in the URL, as on Cost by team (agent decision, unit DTL1, 2026-12-09: P5J found no way to drill from a department to its teams). Every row links: Department Detail and Team Detail share one guard (a global reader, `requireGlobalReader`), so a caller who sees the department may open each of its teams.
- Cost over time: stacked area by team
- Top users in this department: ranked list

A per-department model usage chart is not part of v1; the sections match Phase 4.4 (decided 2026-11-06).

Sections are Panels in one scroll (no tabs; agent decision, 2026-11-16: short pages).

### Team Detail Page

- `PageHeader`: breadcrumb, team name (`h2`), and one meta line with the department, the team's account IDs and the scope note (agent decision, 2026-11-16) — one `AccountIdBadge` per entry of `accounts[]` — normally one, since each team owns exactly one account (System Architecture — *Organizational Hierarchy*); more appear only when the range spans an account remapping), total cost, tokens, and the "Bedrock service charges only" scope note
- Services breakdown table
- Users breakdown table
- Model usage breakdown: bar chart

A per-team cost-over-time chart is not part of v1; the sections match Phase 4.6 (decided 2026-11-06).

Sections are Panels in one scroll (no tabs; agent decision, 2026-11-16: short pages).

### Services Page

- Services table (`UsageTable`: Service Name, Team, Department, Cost, Tokens, Invocations, % of Total), one row per team and service (Data Model — `ServicesResponseSchema`), with the "model usage only" note. The page also carries a Bedrock/LiteLLM source split: see *Source panels on Cost by team, Cost by user and Cost by service* below. The sections match Phase 4.7 (decided 2026-11-06). The "model usage only" note is a one-line `role=note` under the page description; the toolbar has Search, Columns and Export CSV like Ranking (agent decision, 2026-11-16: consistent list toolbar).

### Users Page

- Users table (`UsageTable`: User (`UserAvatar` + user id), Team, Department, Cost, Tokens, Invocations, % of Total), one row per team and user (Data Model — `UsersResponseSchema`), with the "model usage only" note. The sections match Phase 4.8 (decided 2026-11-06). The "model usage only" note is a one-line `role=note` under the page description; the toolbar has Search, Columns and Export CSV like Ranking (agent decision, 2026-11-16: consistent list toolbar). Users renders neutral 20px avatars (*Avatar Colors*). The page also carries a Bedrock/LiteLLM source split: see *Source panels on Cost by team, Cost by user and Cost by service* below.

### Source panels on Cost by team, Cost by user and Cost by service

*Added 2026-11-17 (user, management improvements item 14; decisions D17–D19, unit M5). Amends the Cost by team page (Phase 4.5), *Services Page* and *Users Page* above and L6's Teams "Combined with LiteLLM" panel (LiteLLM spec — *Combined usage and My usage (L6)*), which this layout absorbs.*

- **D17 — Two panels, never one mixed chart (user, 2026-11-17).** Each of the three pages shows a **Bedrock** panel, labelled "AWS-billed", and a **LiteLLM** panel, labelled "LiteLLM-reported", each with its own chart or table, its own provenance label and its own `<Suspense>` + `ErrorBoundary` (Rule 40.4). No chart, series, table column or CSV mixes the two sources. The Bedrock panel is the page's existing table and route, unchanged (`/api/teams`, `/api/users`, `/api/services`); a LiteLLM outage leaves it working. Reason: the user asked that a figure always shows which system reported it.
- **D18 — Three figures, the global sum is L6's combined figure (agent decision, 2026-11-17; L6's rules).** Each page opens with three figures: **Bedrock** (AWS-billed, the page's own total for the range), **LiteLLM** (LiteLLM-reported for the range) and **Combined**. Combined is never Bedrock plus LiteLLM added naively: it is L6's `combined` (direct Bedrock excluding the gateway slice, plus LiteLLM-reported), shows its parts, carries the estimate mark, and follows the "gateway not configured" rule (warning for global readers, the total hidden otherwise; shared contract §5). The figures come from L6's `GET /api/litellm/combined/organisation` and its components (`components/litellm/combined/*`); no new route. Reason: one rule for the combined figure everywhere (LT8, counted-once fixture).
- **What each LiteLLM panel shows (agent decision, 2026-11-17: only reads already on the allowlist, inside the LD34 call budget):**
  - *Cost by team:* the app teams of the Organisation view (`GET /api/litellm/org` — `appTeams[]`, spend for the range, source badge "LiteLLM team" or "Sum of members", coverage), plus the LiteLLM teams total as the panel total (LD33). For Admin, org-admin and Auditor each linked row offers "Sum of members" on request (the second figure, with the *Why the figures differ* text — App Teams spec), and so does each unlinked row the Organisation read left as `open-team` (its member sum), both through `GET /api/litellm/teams/[teamId]?include=memberSum` — the place this figure moves to from the Team page (D7), beside Team usage (MI-D7, coordinator decision, 2026-11-17, under the user's delegation; reason: one reader per figure, so no new route). A created team (no AWS account, D5) appears here and, in the Bedrock panel, as a "No AWS account" table under the Bedrock table (M5-D3), never `$0` (the panel adds the `hasAwsAccount: false` teams of `GET /api/access/org-units`; `GET /api/teams` and its schema are unchanged). *(The Organisation tab no longer shows that table, 2026-11-25; the route still returns `appTeams[]`.)*
  - *Cost by user:* the LiteLLM users list (`GET /api/litellm/users` with no search text, 25 a page, server-side paging; D16a), with `spend` labelled "LiteLLM-reported, total to date" because `/user/list` does not cover the selected range; the range figure for one person is the user detail on Management → LiteLLM → *LiteLLM users*. Under the Organisation cap (LD23) per-user spend is hidden and the panel says so.
    *Search (user, 2026-12-09: "In the cost by user, add a search. Similar to other searches"):* the Bedrock table already had the `UsageTable` search; the LiteLLM panel gains a `SearchInput` ("Email or user id", 500 ms debounce, 2 to 100 characters, a one-character term shows "Type at least 2 characters" and sends nothing; a term change returns to page 1), the same pattern as Management → LiteLLM → *LiteLLM users*. A term sends `GET /api/litellm/users?q=<term>&page=1`, which answers the search shape (D-LF1): one page of 25, no pager, in its own section boundary keyed on the term; no match reads "No LiteLLM users match your search." Clearing the term returns to the paged list. Agent decision: the term stays in local state like the LiteLLM users tab, not in the URL, because the panel's paging is local too.
  - *Cost by service:* **D19 — honest gaps (agent decision, 2026-11-17).** LiteLLM reports no cost by service (a service comes from CloudTrail inference profiles, Rule 20.10), so the panel shows the LiteLLM total for the range and its split by provider (L6's `byProvider[]`) and the line "LiteLLM does not report cost by service." It never maps a LiteLLM key alias or tag to a service. **Q7 (user, 2026-11-17): no.** A LiteLLM dimension (key alias, tag) does not stand for "service".
- **"Not in LiteLLM", never `$0`:** a person or team with no LiteLLM user or link shows "not in LiteLLM" (App Teams spec — *Member sum*).
- **Who:** the three pages stay global-reader only (Access Control — B1-2); a lead has no AWS cost view (decided 2026-11-17).
- **Plan decisions M5-D1 to M5-D7 (agent decisions, 2026-11-18, unit M5; Rule 00.3):**
  - **M5-D1 — The Bedrock figure is the page's own total, organisation-wide.** It is `Σ rows.cost` of the page's own Bedrock route for the range (`/api/teams`, `/api/users`, `/api/services`, with `dateFrom`/`dateTo` only). The Cost by team department filter narrows the table, not the three figures, because LiteLLM and Combined are organisation-wide. On Cost by user and Cost by service the figure is model usage only, like their tables. It shares the query key of the panel's unfiltered request. Reason: D18 "the page's own total for the range"; the Combined card shows its own parts, so no reader needs the three to agree.
  - **M5-D2 — L6's "Combined with LiteLLM" panel leaves Cost by team.** Its *Combined* column held both sources, which D17 forbids. `CombinedTeamsPanel` and its test are removed; `GET /api/litellm/combined/teams` stays with no UI consumer. Team Detail keeps `CombinedTeamCard` (a figure with its parts, not a mixed column).
  - **M5-D3 — Created teams are a second table inside the Bedrock panel.** Teams with `hasAwsAccount === false` from `GET /api/access/org-units` render under the Bedrock table, captioned "Teams without an AWS account", each Bedrock cell "No AWS account", never `$0`, never in the Bedrock table, its sort, % of total or CSV. Reason: `GET /api/teams` and its schema are unchanged, and the Bedrock table and CSV stay rollup-only (Rule 20.3). ~~The client parses org-units with a tolerant local schema (only an explicit `false` counts), so M5 works before and after M2.~~ Superseded after M2 (2026-11-18; implementation-phases — M5 "Built after M2"): the panel reads through the strict shared `OrgUnitsResponseSchema`, so a team without `hasAwsAccount` fails the read and the section shows its error (unit P5S1, 2026-12-01).
  - **M5-D4 — The one-person pointer moves.** The Cost by user note "Combined … under Management → Users" is removed; the LiteLLM panel carries "The range figure for one person is under Management → LiteLLM → LiteLLM users" linking `/dashboard/manage/litellm/users`.
  - **M5-D5 — "Sum of members" on request** (builds on MI-D7, coordinator decision). A per-row button; the read (`GET /api/litellm/teams/[teamId]?include=memberSum`) runs only after the press, so the panel's first load makes no team request (App Teams AT6). Offered on a linked row (with *Why the figures differ*) and on an `open-team` row; not on an unlinked row whose `spend` the Organisation read already summed. Row states: `422 TOO_MANY_MEMBERS` "Too many members to sum (over 200)", `403 OPERATION_DISABLED` "Switched off", `503 LITELLM_UNAVAILABLE` "LiteLLM unavailable", `404` "Team not found"; other errors reach the panel boundary.
  - **M5-D6 — LiteLLM panels draw a table only when they have rows.** Not configured shows "LiteLLM not configured"; empty shows a one-line text. Reason: no empty grid, one table per page in the common empty state.
  - **U-W6 — Role gate (2026-11-18).** `TeamSumOfMembers` has no role check of its own; it relies on the page's global-reader gate (Access Control — B1-2) and the route's own check. The Bedrock-figure estimate mark: on Cost by user and Cost by service the Bedrock figure sums `costEstimated: true` rows and carries the Estimated mark (Rule 20.3); Cost by team stays exact.
  - **M5-D7 — `hidden` visibility draws neither the LiteLLM nor the Combined figure.** Global readers get `show` or `warn` (L6 *Visibility*), so this is defensive. Not configured (`configured: false` or `litellm === null`): the LiteLLM figure reads "Not configured" and there is no Combined figure (a Bedrock-only number is never labelled combined, L6 *States*).

### Settings Page

*Split into tabbed route pages 2026-11-16 (user: "the Settings screenshot is too large; break it down into pages or tabs at the top"; unit D, implementation-phases — *Settings admin area*). The page was one scroll about 12,100 px tall at 1440 wide.*

- **Tabs are routes** (agent decision, 2026-11-16, reason: a route per tab gives deep links, a working Back button and server-side authorization, and renders one group at a time). A tab row sits at the top of every Settings page, built on the existing shadcn `Tabs` (`components/ui/tabs.tsx`; no second Tabs component) with the active tab taken from the route and each trigger a link. The row scrolls horizontally on 375 and never scrolls the page.

  | Tab | Route | Contents | Visible to |
  |---|---|---|---|
  | AWS accounts | `/dashboard/settings/accounts` | Account registry (add/edit/deactivate; `Admin` role; read-only for other members) | everyone with Settings |
  | Sync and data | `/dashboard/settings/sync` | Sync status, Tag coverage (Phase 4.9b, 2026-12-15), Data retention | everyone with Settings |
  | LiteLLM | `/dashboard/settings/litellm/<section>` | the LiteLLM configuration sections under the sub-tabs below (unit A2, 2026-11-17; formerly the panel's in-page tabs; Team links and Users moved to Management → LiteLLM, D3) ([LiteLLM spec](2026-11-10-litellm.md) — LD24; the panel's edit flags are LiteLLM unit L3d2) | `internal-admin`, `internal-org-admin`, `internal-auditor` |
  | Access | `/dashboard/settings/access/<group>` | the access sections under the sub-tabs below | per `accessCapabilities(viewer)`: at least one sub-tab is visible |
  | Audit | `/dashboard/settings/audit` | Audit log, Access review | `internal-admin`, `internal-auditor` |

- **Index and unusable tabs.** `/dashboard/settings` redirects on the server to the caller's first visible tab (the order above; AWS accounts is visible to everyone, so today every caller lands there). A tab the caller cannot use is not rendered in the row, and its URL returns the same `404` page as a missing one — each tab page authorizes itself on every request (a layout alone is not re-run on soft navigation); roles, grants and scopes are never cached (Rule 60.10). The write routes still enforce the permission matrix (Rule 10.3).
- **LiteLLM sub-tabs** (unit A2, 2026-11-17; a second route-tab row under the LiteLLM tab, the same strip as Access): **Connection**, **Guardrails** and **Gateway** (LiteLLM unit L6, 2026-11-17: the gateway principals and account ids; Admin edits, Auditor and org-admin read only, LD24; LiteLLM spec — *Combined usage and My usage (L6)*) at `/dashboard/settings/litellm/{connection,guardrails,gateway}`, links with `aria-current="page"` on the active one, so the sub-tab is in the URL and Back steps across sub-tabs. *Amended 2026-11-17 (agent decision, management improvements D3; unit M1):* Settings → LiteLLM keeps **configuration only** (Connection, Guardrails, Gateway); **Team links** and **Users** moved to Management → LiteLLM (*LiteLLM teams* and *LiteLLM users* tabs, *Management pages* — *LiteLLM area*), and their old routes `/dashboard/settings/litellm/team-links` and `/dashboard/settings/litellm/users` redirect there (*Routes and redirects*). Previously (superseded 2026-11-17 by D3, Team links and Users moved out): five sub-tabs **Connection**, **Guardrails**, **Team links**, **Users** and **Gateway** at `/dashboard/settings/litellm/{connection,guardrails,team-links,users,gateway}` (four before L6 added Gateway). `/dashboard/settings/litellm` redirects on the server to the caller's first visible sub-tab; an unknown or unusable sub-tab is the same `404` as a missing page; an old `/dashboard/settings/litellm#<section>` link lands on its route. *Agent decisions (2026-11-17, unit A2):* (1) visibility follows `litellmPanelCapabilities(viewer.roles)`: the three roles that see the LiteLLM tab see every sub-tab, read-only where their edit flag is off (LD24: Connection and Gateway edit Admin only; Guardrails and Team links Admin and org-admin; Auditor read-only) — reason: every one of them can read every section today, and hiding a read-only section would remove information LD24 grants (*amended 2026-11-17, LiteLLM L6: Gateway added, read-only for org-admin and Auditor*); (2) one dynamic `[section]` route rather than one page per sub-tab — reason: one authorization path, as `access/[group]`; (3) Team links and Users explain their empty state when no LiteLLM team is linked (gap G7 of the L3b acceptance review), naming who can link a team — they keep it on Management → LiteLLM (D3). *Gap G3 (tab in the URL, Back steps tabs; L3b acceptance review):* closed for Settings by these route sub-tabs; **obsolete for the LiteLLM page**, whose tab row Slice B2 removed — its views are Management sidebar items, each its own route (*Navigation (Sidebar)*).
- **Access sub-tabs** (a second tab row under the Access tab; a section a caller cannot use is not rendered, and a sub-tab with no visible section is not rendered):

  | Sub-tab | Segment | Sections (anchor slug) |
  |---|---|---|
  | People | `people` | Members (`members`), Team admins (`team-admins`), Pending and stale access (`pending-access`) (superseded 2026-11-27 by *Team page, round 4*, unit TM2: no separate section; an old `#pending-access` link opens the member list) |
  | Visibility | `visibility` | Visibility (`visibility`) |
  | Roles and mapping | `roles` | Group mappings (`group-mappings`), Role grants (`role-grants`) |
  | Identities | `identities` | Identity links (`identity-links`), Identity mapping (`identity-mapping`) |
  | Sign-in | `sign-in` | Password users (`password-users`), Per-user approval (`per-user-approval`) |

  **Addressing (agent decision, 2026-11-16, reason: the same as for the first row, and a `?tab=` param would let the client choose what the server must authorize; Rule 40.5 reserves nuqs for state a page owns, not for navigation between authorized pages):** the sub-tab is a route segment, `/dashboard/settings/access/<segment>`. `/dashboard/settings/access` redirects to the first visible sub-tab; an unknown or unusable segment is the same `404`. Audit log and Access review stay on the Audit tab; they are not Access sub-tabs.
- **Hash compatibility.** Any old `/dashboard/settings#<section-slug>` link (the twelve slugs in the tables above and the Audit tab) keeps working. A small client resolver mounted in the Settings layout maps the slug to its route and replaces the URL with `<route>#<slug>` (for example `#role-grants` to `/dashboard/settings/access/roles#role-grants`, `#audit-log` to `/dashboard/settings/audit#audit-log`), so the anchor still scrolls. The browser keeps the fragment across the server redirect of the index. A slug whose tab the caller cannot use is ignored (the caller stays on the page the redirect chose). The Access Control step-up (*Recent authentication*) does not go through the resolver: its fixed two-value allowlist is the final tab URLs `/dashboard/settings/access/roles#role-grants` and `/dashboard/settings/access/sign-in#password-users`, so it lands on the tab directly, with the fragment best-effort (D33a); the actions still take a section key, never a URL.
- **Size target.** No tab taller than about two screens at 1440×900. Shorter is fine; split a tab further only if it exceeds that. No tab scrolls horizontally at 375, 768, 1024 or 1440.
- **Each tab page is a Server Component shell** with its sections in their own `<Suspense>` and `ErrorBoundary` (Rule 40.4, 60.12), exactly as before the split; one failing section never breaks the others.
- **Scope limit (unit D).** The unit changes structure only: routes, the two tab rows, visibility and redirects. It uses the existing `Tabs` and the existing section components and does not depend on the compact-UI components (`Panel`, `KeyValueList`, `PageTabs`, `PageHeader`) that live on the unmerged ui-compact branch; the compact restyle of the tab pages follows when ui-compact lands. No change to `lib/nav.ts`: the sidebar's Settings item keeps `/dashboard/settings` and stays active on every nested route (`isNavItemActive`), and the page title stays "Settings".
- Account registry: add/edit/deactivate accounts, map to dept/team (`Admin` role; read-only for other members)
- Sync status: last run time, success/error count, next scheduled run
- Tag coverage (Phase 4.9b; 2026-12-15): per-team percentage of tagged vs untagged usage, one `TagCoverageBar` row per team the caller may see, over the last 30 UTC days (the `30d` preset, TG-D2), sorted by `totalTokens` descending; a team with no usage shows "No usage", never 0% (TG-D3); the section sits between Sync status and Data retention, in its own Suspense and ErrorBoundary
- Data retention: TTL configuration display (from unit CFG, the `data.retention.dailyRollupDays` value and its source; System Architecture — *Configuration file*, 2026-11-17)
- Access (Phase 4R; [Access Control spec](2026-11-10-access-control.md)): **Members** (add by email/UPN, remove, move; ~~plus the **Pending and stale** access lists~~ *(superseded 2026-11-27 by* Team page, round 4*, unit TM2: invites are rows of the member and admin lists)*, built in 4R.4 — Access Control D34, reversed by the user 2026-11-15; a scoped read route, filtered by the management-read rule), **Team admins** (team and department scopes), **Visibility** (team settings, department settings and cap, "limited by department" hints), and `internal-admin`-only **Group mappings**, **Role grants** (re-authentication prompt and reason field), **Identity links**, **Password users** (create with a one-time setup link shown once, reset, TOTP reset, disable, delete, the SSO reference, bind status and conflicts; the password sign-in switch), **Per-user approval**; **Audit log** and **Access review** export for `internal-admin` and `internal-auditor`. Team and department pickers list the account registry through `GET /api/access/org-units`, scoped to what the caller manages, and member and admin rows show each person's name and email (Access Control D37). A re-auth write in Role grants or Password users opens "Confirm it's you" and returns to that section (Access Control — *Recent authentication*; the return lands on the section's tab and sub-tab through the hash resolver above). Sections a caller cannot use are not rendered; SSO-managed rows show a read-only "Managed in Entra" badge. Forms meet the Phase 5 floor (axe clean, keyboard, visible focus).

**Administration tabs (decided 2026-11-16, user, from the mock-up review; supersedes the vertical secondary navigation and the `section` parameter in the next paragraph; built by unit D of the LiteLLM role-views run, which owns the Settings page — this spec fixes only the look).** Administration holds the `internal-admin` and `internal-org-admin` configuration of the app and the organisation and stays the last sidebar item. Settings is split into **route tabs** at the top of the page, each its own route — *AWS accounts*, *Sync and data*, *LiteLLM*, *Access* — with a second route-tab row inside *Access* and inside *LiteLLM* (the Settings → LiteLLM tabs below); both rows use the one `Tabs` component (*Layout* — *Tabs vs secondary navigation*). `/dashboard/settings` opens the first tab the caller can use, and old `#slug` links redirect to the tab that holds the section. `?section=` links get no redirects (agent decision, 2026-11-17, coordinator; reason: the `section` parameter never shipped, so no saved link exists). Changes from the review:

- **Team membership leaves Settings → Access** for Management → Team (*Management pages*): the **Members** and **Pending and stale** lists of a team move there. Settings → Access keeps the organisation-wide access settings (Team admins, Visibility, Group mappings, Role grants, Identity links and mapping, Password users, Per-user approval) and shows a one-line link "Team membership is managed under Management → Team".
- **Audit leaves Settings** (agent decision, 2026-11-16, addition 6 — *Management pages*): the Audit log and Access review live on the one Audit page under Management; the former Settings audit entry redirects there, so the Settings tab row has no *Audit* tab.
- **Settings small UX (unit ST1; user, 2026-11-18, decisions made 2026-11-23 for the build).**
  - **LiteLLM connection result (D-ST4).** After **Test connection** the section shows a green check and "LiteLLM connection is ok", or a red cross and the error, icon and text together (never colour alone), in an `aria-live` region. The Base URL field offers the value of `LLM_LENS_LITELLM_BASE_URL` (default `http://localhost:4000`) when no connection is saved; the offered value is never saved by itself, and the allowed-hosts rule is unchanged, so `localhost` is still refused where it is not allowed (production). Reason: a first-time admin sees a working example, and the allowlist stays the only gate ([LiteLLM admin guide](../guides/litellm-admin.md)).
  - **Add account (D-ST5).** The form asks for **AWS account ID** (typed, 12 digits: it is the number of the account whose cost is collected, so the server cannot invent it; user, 2026-11-18, "Yes, keep it typed"), and for the **Department** and **Team** by name, or by picking an existing one. The server generates `departmentId` and `teamId` (Data Model — *API Routes*). Picking an existing one uses **Existing department** / **Existing team** selects that fill the name, so the body never carries an id. **Edit account** (coordinator decision, 2026-11-24, review round 1; reason: without picks an account could not move between teams or departments, and editing a name would rename one account's copy of a shared id) gets the same **Existing department** / **Existing team** picks and sends the picked ids in the unchanged PATCH; the name fields follow the picked ids and are not free text. The team pick lists only the picked department's teams, and a department change needs a new team pick: Save stays disabled until one is made (coordinator review round 2, 2026-11-24; reason: a team id never crosses departments, as on create). Renaming a shared team or department is out of scope (`docs/future-improvements.md`). Reason: nobody should type an internal id. *(The form's layout, the **Existing department** / **Existing team** selects beside the name fields on Add and Edit, is superseded 2026-12-02 by unit AF1: the bullets below, AF-D1–AF-D7; the server rules and request bodies stay.)*
  - **Add account, one question each (unit AF1, 2026-12-02; the server
    rules of D-ST5 are unchanged).** Replaces the form description above.
    - **AF-D1 — say what the form does.** Title **Add AWS account**.
      Description: "Registers an AWS account so that its Bedrock cost is
      collected, and puts it in a department and a team." Below the fields:
      "To make a team that has no AWS account, use Management → Team → New
      team." The button reads **Add account**.
    - **AF-D2 — each thing is asked once.** Four fields: **AWS account ID**,
      **Account name**, **Department**, **Team**. Department and Team are each
      **one** control: a select of the existing ones whose last choice is
      **New department…** or **New team…**; that choice shows one name field
      under the select. There is no separate name field beside a pick. With
      no department yet, the name fields show at once and there is no select.
    - **AF-D3 — the team follows the department.** The Team select lists the
      teams of the picked department that have an AWS account. With a new
      department the Team select is not shown, only **Team name**. Changing
      the department clears the team.
    - **AF-D4 — nothing is made silently.** After a successful add, a status
      line (`role="status"`) names what was made: "Added account N." and,
      only when they are new, "New department D." and "New team T.".
    - **AF-D5 — help where the label is not enough** (`FieldHelp`). Account
      name: "A label for this AWS account, for example its alias. It is not
      the team's name." Team: "The team whose cost this account counts
      towards. A team made under Management → Team cannot hold an AWS
      account."
    - **AF-D6 — Edit account** shows the same single select for Department
      and for Team, without the read-only name fields. It has no **New…**
      choice: Edit only picks existing ones, as decided on 2026-11-24.
    - **As built (agent decisions, 2026-12-02, unit AF1):** a **New…**
      choice keeps its select in place, with the name field under it, so
      an existing team can be picked again; only a new department hides the
      Team select (AF-D3). After a successful add the dialog stays open,
      shows the status line and clears the form for the next account
      [reason: the status line needs a place to be read; the registry
      list refetches behind it]; Escape or Close ends it. One source
      feeds both selects on Add and Edit: the account registry
      (`/api/accounts`), whose teams all have an AWS account, so a created
      team is never listed.
    - **AF-D7 — unchanged:** the request bodies (names on create, picked ids
      on edit), the routes, the roles, the `409` for a created team's name.

    Tests (AF1):

    | Test | Proves |
    |---|---|
    | T-AF1 | With departments: the dialog shows four labelled controls and no "Existing department" or "Existing team" label |
    | T-AF2 | **New department…** shows the name field and hides the Team select; picking a department again hides the name field and clears it |
    | T-AF3 | The Team select lists only the picked department's teams with an AWS account; a created team is never listed |
    | T-AF4 | The body sent is the same shape as before (names, no id), for a picked and for a new department and team |
    | T-AF5 | With no department: two name fields, no select |
    | T-AF6 | The status line names only what was new |
    | T-AF7 | Edit account: one select each, no read-only name field, no **New…** choice; the PATCH body is unchanged |
    | T-AF8 | e2e (`settings.spec.ts`): add an account to an existing department and a new team; the registry row shows it |

  - **Identity pickers (D-ST2).** In Settings → Access, the identity pickers of Identity links and Person are a search box: at least 2 characters, debounced, at most 10 results, matched on name, email or UPN through `GET /api/identities/directory?q=` (Access Control — *API routes*). Reason: a full directory list does not scale and a person is found by name.
  - **Audit page header (D-ST6).** **Export access review (CSV)** sits in the header of Manage → Audit as a secondary button (one filled primary per view, Rule 40.9); the Access review section keeps its content, including its own export link (agent decision, 2026-11-23, reason: "keeps its content"; the section is outside ST1). This refines the page-action sentence in the *Audit* bullet above.
- **Interim, until compact workspace Slice B builds the Management pages (agent decision, 2026-11-16, unit D; reason: `/dashboard/manage/team` and `/dashboard/manage/audit` do not exist yet, so removing these sections now would leave them unreachable).** Unit D ships an *Audit* tab (`/dashboard/settings/audit`) and keeps Members and Pending and stale on the Access → People sub-tab, as in the unit D rules above. Slice B removes them when it adds the Management routes and the audit redirect. The second route-tab row inside *LiteLLM* is not built by unit D: the in-page tabs stay with `LiteLLMPanel` (unit A1) for now, and unit A2 owns the route-tab row (agent decision, 2026-11-17, coordinator; reason: A2 builds the LiteLLM routes that the row links to). Lead and user keep the *AWS accounts*, *Sync and data* and *Access* tabs until Slice B applies the Administration row of Access Control — *Navigation and landing by role* (agent decision, 2026-11-17, coordinator; reason: that row changes landing and visibility for the whole app, which is Slice B's scope, not the tab routes').

**Administration layout (agent decision, 2026-11-16: 15 sections on one 12,000px page had no structure; LiteLLM-admin and Linear-settings pattern; navigation superseded the same day by *Administration tabs* above — the group contents, section rules and Panel rules below still apply, minus the Members, Pending and stale, and Audit sections that moved).** Before the route tabs, Settings was one route, `/dashboard/settings`, with a vertical secondary navigation (224px, sticky; a labelled select below `lg`) and the active group in the URL (nuqs `section`). Groups, in order: **AWS accounts** (`accounts`, default: Account registry), **Sync and data** (`sync`: Sync status, Data retention; Tag coverage (4.9b, built 2026-12-15)), **LiteLLM** (`litellm`: the Settings → LiteLLM panel and its tabs, *LiteLLM Page*), **Access** (`access`: People — Members, Team admins, Pending and stale; Visibility; Roles and mapping — Group mappings, Role grants; Identities — Identity links, Identity mapping; Sign-in — Password users, Per-user approval), **Audit** (`audit`: Audit log, Access review). A group with no section the caller can use is not rendered; an unknown or unauthorised `section` falls back to the first visible group. Every section keeps its `h2` text and its `id` slug; a `#slug` hash (including the step-up returns `#role-grants` and `#password-users`) selects the group that contains it and scrolls to the section, so no return-URL parameter is introduced (Access Control — *Recent authentication*). Each section is a Panel; read-only configuration is a key–value list; forms keep the 72ch measure; destructive actions sit last in a separated row of their Panel (deactivate account, reset toggles) or last in a row's actions; one filled primary button per view.

### Account Page

*Added 2026-11-15 (Access Control D30).* `/dashboard/account`, reached from the user menu; every signed-in role.

- **Password users:** a "Change password" form — current password, new password and confirm new password (no code since 2026-11-27, Access Control D38) — posting to `POST /api/account/password`. Inline errors: the generic refusal, `WEAK_PASSWORD` (12–128 characters, not a common password), mismatched confirmation (client-side, before sending). On success a confirmation message; the page stays signed in and other sessions end (Access Control D29).
- **Other sign-in methods** (Entra, master user, dev login): the sign-in method and a short note on where the credential is managed; no form.
- Forms meet the Phase 5 floor (axe clean, keyboard, visible focus, labelled fields, `autocomplete` `current-password` / `new-password`).

The top-bar `h1` reads "Account"; the page renders the sign-in facts as a key–value list in a Panel and no second "Account" heading (agent decision, 2026-11-16: the fallback "Dashboard" title was wrong).

### LiteLLM Page

*Added 2026-11-10 (unit L0); built from L3. [LiteLLM spec](2026-11-10-litellm.md).*

- **Sections** (each in its own `<Suspense>` + `ErrorBoundary`, Rule 40.4): *My usage* (all roles: own LiteLLM spend, budget with reset time, effective limits, own keys' metadata), *Team spend & budgets* (Lead, Admin, Auditor: `MetricCard`s for spend against `max_budget` and `soft_budget`, daily spend chart), *Members* (`UsageTable` with `UserAvatar`, member spend, budget and limits; Lead/Admin actions per enabled operation), *Keys* (alias — under the Organisation cap "…" plus the token id's last four characters, LiteLLM spec LD27; the masked `key_name` was never built — models, budget, spend, expiry, blocked state — never a value), *Model access* (the team's models from the proxy list), *LiteLLM audit* (Admin, Auditor: a `DataTable` of LiteLLM's own audit entries — time, actor, action, object, changed field names — with "via dashboard" on entries the dashboard made; no values; LiteLLM spec — *Audit*, amended 2026-11-14).
- **Provenance label:** every LiteLLM-only figure carries a "LiteLLM-reported" badge (Status & Feedback — reuse the existing badge style) with the tooltip "Calculated by LiteLLM from its price map; not billed cost." Combined figures (L6) show their parts on hover or expansion.
- **States:** "not connected to LiteLLM" for the L4 write refusal on an unlinked team only (*Superseded 2026-11-17 (L4b)* for the read view: an unlinked team shows its member sum, the line "This team has no LiteLLM team of its own. Budgets, limits and keys are managed in LiteLLM." and the "Sum of members" badge; LiteLLM spec — *Views by role*), "LiteLLM unavailable" (inline, section-level) on an outage, "LiteLLM not configured" when the service key or URL is missing (on the Organisation and Team pages it replaces the LiteLLM figures, the app teams stay listed with "Not available" spend, and no LiteLLM control renders — LiteLLM spec LD37); an unlinked Viewer gets an `EmptyState`.
- **Shown-once key dialog:** after generate or rotate, a dialog shows the value once with a copy action and the warning "This key will not be shown again"; closing it discards the value.
- **Team-key budget note:** "Only the team and team-member budgets are enforced on team keys; the owner's personal budget does not apply."
- **Controls** for disabled or Enterprise-only operations are not rendered; destructive actions (remove member, reset spend, delete key) confirm in a dialog, never a browser `confirm()`.
- **Team configuration page (L4, 2026-11-16; interim until ui-compact Slice B, agent decision 2026-11-16, confirmed by the user 2026-11-17; LiteLLM spec LD25):** `/dashboard/litellm/team-config` hosts L4's write controls as standalone components (`components/litellm/team/*`, taking the team and the caller's capabilities as props) until Slice B mounts them on Management → Team (`/dashboard/manage/team`, *Management pages*) and the interim route redirects there — a team picker, then sections *Members*, *Keys*, *Budget and limits*, *Models*, each in its own Suspense + ErrorBoundary; destructive actions (remove, reset spend, delete key) confirm in an `AlertDialog`; a generated key is shown once in a dialog with a copy button and a "you will not see this again" note; Lead/Admin/org-admin only (LiteLLM spec — *Team configuration page*).
- **Tabs (L3b, 2026-11-16; superseded the same day, user, by the mock-up review):** L3b grouped the page's sections into tabs — *My usage*, *Team*, *Organisation*, *Users*, *Audit* — with the shadcn `Tabs` component and `?tab=` URL state. The tab row is replaced by the **Management** sidebar items, each its own route, and `/dashboard/litellm` (with any `?tab=`) redirects (*Navigation (Sidebar)*, *Management pages*); each view keeps its sections' Suspense + ErrorBoundary and its "LiteLLM-reported" labels (LiteLLM spec — *Views by role*). The *Users* tab and the Settings *Users* tab (moved to Management → LiteLLM → *LiteLLM users*, 2026-11-17, D3, where it opens on a list, D16a) share one search component: a labelled search input, results in a shadcn `Table` (at most 25 rows, so no TanStack paging), a selected user's spend and daily spend below. *Amended 2026-11-24 (LF1): the shared parts are the search results and the user detail (~~`UserSearch`, `UserDetail`~~ *superseded 2026-11-26, LP2: `UserSearch` deleted, no importer; the detail moved to the LiteLLM user page*); the LiteLLM users tab draws its own list, with no link-state column (D-LF4) and the linked account shown in the detail, and parses its search with the search schema (D-LF1).*
- **Settings → LiteLLM** (`internal-admin`; `internal-org-admin` edits *Guardrails* and *Team links* and sees *Connection* and *Gateway* read-only, LD24; read-only for `internal-auditor`; tabbed from L3b: *Connection*, *Guardrails*, *Team links*, *Users*, and from L6 *Gateway* — Admin edits, org-admin and Auditor read only, 2026-11-17; **amended 2026-11-17, D3:** *Team links* and *Users* moved to Management → LiteLLM, with the same permissions — *Management pages* — *LiteLLM area* — so the panel keeps *Connection*, *Guardrails* and *Gateway*): connection URL, edition (read-only), service-key status ("configured: yes/no" — no entry, reveal or rotate), connection test result, operation toggles, gateway principals and account ids (L6), team links (link and unlink with an inline confirmation; re-linking is unlink, then link — D4a, 2026-11-18), orphaned LiteLLM members. Per-section edit flags come from one pure helper in `lib/auth/` (`litellmPanelCapabilities`); a read-only section renders no write control at all (no switch, Save, Reset, connection test or link control), so the UI can issue no write the role lacks (LD24; org-admin toggle and team-link writes: LT22).
  - **Guardrails grouping (agent decision, 2026-11-16, unit A1 — G6):** the ~33 operation switches are grouped by operation family, in this order: *Team writes*, *Member writes*, *Key writes*, *Team reads*, *User reads*, *Key and spend reads*, *Proxy reads*, then *Other operations* for any name not mapped (never dropped). Each group has a heading and a one-line description (its accessible description); each row shows the operation's LiteLLM call from the LiteLLM spec's *Reads* / *Writes* tables. Empty groups are omitted; order inside a group and the defaults are unchanged. Reason: a flat list of ~33 switches is hard to scan, and the spec's own tables already split operations by family. (agent decision, 2026-11-18, unit M3: `createUser` sits in *Member writes*, because it builds the same LiteLLM user body as `addTeamMember` and no *User writes* family exists.)

### Access states and scoped labels

- **No access** (session the policy cannot resolve): a full-page `EmptyState` — "You don't have access to LLM Usage Lens. Contact your administrator."
- **No team** (`internal-viewer` without a member team or admin scope): *My usage* plus "Ask your team lead for access".
- **Not visible** (a team or department hidden by visibility): a neutral inline notice, never a zero.
- **Scoped labels:** a page whose content the caller's scope narrows states the scope in a `ScopeLine` (*Layout* — *Page frame*); no organisation total includes out-of-scope cost. (Amended 2026-11-17, Slice B1: the Usage pages are shown only to global readers, who see everything, so no scope line renders there and the 4R.5 "Showing your teams only." notice is removed; the first page that shows a `ScopeLine` is the B2 Team page. Access Control — *Navigation and landing by role*, B1 decisions.)
- **`ScopeLine` wording (agent decision, 2026-11-17, Slice B1; the spec gave only the team example):** the label is "Showing teams you lead" for a lead with team scopes, "Showing departments you lead" for a lead with only department scopes, and "Showing your team" for a member; a global reader gets no line. Reason: one parallel phrase per scope kind, following the *Page frame* example. `scopeLabelFor` (`lib/scope-labels.ts`) and `ScopeLine` have no page that mounts them in B1; the B2 Team page is the first (Rule 30.2 noted: they replace the 4R.5 notice markup this slice removes).
- **Role-aware landing:** a global reader (`internal-org-admin`, `internal-admin`, `internal-auditor`) → Overview ("Cost overview", `/dashboard`); everyone else — `internal-team-admin` of any scope, `internal-viewer` and members → *My usage* (`/dashboard/me`) (decided 2026-11-16, user; built in Slice B1, 2026-11-17). The landing is decided on the stored scope, not on the role claim, because the scope is what the pages filter on (agent decision D-R5-2a, 2026-11-16). `/dashboard` and `/dashboard/home` redirect a non-global caller to *My usage* (Access Control — B1-3).
- **Department-only admins (agent decision D-R5-2, 2026-11-16; superseded 2026-11-16 (user) by *Navigation and landing by role*; removed from code in Slice B1, 2026-11-17):** a lead of any scope, department included, lands on *My usage* (`/dashboard/me`).
- **Overview opt-out and scoped Overview link (agent decision D-R5-1, 2026-11-16; superseded 2026-11-16 (user) by *Navigation and landing by role*; removed from code in Slice B1, 2026-11-17):** `?view=overview` has no effect; the Overview is not reachable for a non-global caller.
- **Access-state copy (agent decision D-R5-4, 2026-11-16):** the page and nav label is "My usage"; its heading is "Your Bedrock usage"; the no-team state says "Ask your team lead for access"; a hidden team or department reads "not visible" with no zero shown; an empty period reads "No Bedrock usage". Reason: the empty-state precedent in this spec. (The "your teams" notice part of D-R5-4 is superseded, 2026-11-17, Slice B1: the notice is removed with the lead's Usage view — *Scoped labels* above.)

### Management pages

*Added 2026-11-16 (user, mock-up review: decisions and the eight accepted additions). Roles per Access Control — *Navigation and landing by role*; LiteLLM data per the LiteLLM spec — *Views by role*. Every figure keeps its provenance label; LiteLLM-reported and AWS-billed figures are never added together (L6's combined rules aside).*

- **My usage** (`/dashboard/me`, every signed-in role; a **Usage** sidebar item since 2026-11-17, user — the page is unchanged). The caller's own usage: the 4R.5 own Bedrock usage (`/api/me/usage`) and the LiteLLM *My usage* view (spend, budget with reset time, limits, own keys' metadata), each labelled with its source. It answers "why": a spend-by-day chart and a spend-by-model breakdown of the caller's own data — lazy-loaded Recharts in `ResponsiveContainer`, series coloured by the model token from `packages/shared` (Rule 40.2, 40.3). A **"Request a budget increase"** link addresses the caller's team lead as a `mailto:` link or a copyable address; no outbound-message feature is added, and the link is absent when no lead is known. The date range stays; sync badges are hidden for a lead and a user (*Layout*).
- **Team** (`/dashboard/manage/team`; lead for the teams it leads, `internal-org-admin` and `internal-admin` for every team; `internal-auditor` read-only — Access Control). **A list, then one page per team** (unit TM1, 2026-11-23; previously one page) for a team's usage and its management, replacing the LiteLLM *Team* tab and the Settings team membership. `PageHeader`: ~~team selector (nuqs `team`; a lead's list holds only the teams it leads)~~ *superseded 2026-11-23 by* **List, then the team** *(unit TM1, below)* and the `ScopeLine` for a lead; below the header, the view tabs *Members*, *Budgets*, *Keys* (`PageTabs`; amended in B2b, 2026-11-17, to match the build: tabs below the header, not in it). Usage: team budget, members, keys' metadata, model access (the team spend figure moved to *Team usage*, D7, 2026-11-17, user). Management: **New team** (admin, org-admin; D5, D6), member search, **Add member**, **Edit budget**, **Reset spend** (a button at the right of each member row), **Remove member**, and a bulk **"Reset spend for all members"** above the member table.
  - **List, then the team (unit TM1, user item 7, 2026-11-18; D-TM1–D-TM4; review round 1, 2026-11-23).**
    - **The list (D-TM1).** `/dashboard/manage/team` is a table of the app teams the caller may see (a lead: the teams of its team scopes and of its department scopes; a global reader: every registry and created team) with the columns name, department, members and LiteLLM team. A row's name links to `/dashboard/manage/team/[teamId]`. A caller with one team still sees the list first (the user's words). **New team** stays on the list page (D-TM4); on success it opens the new team's page (agent decision, 2026-11-23: the old "selected in the team picker" has no picker to select in).
    - **The LiteLLM team column by role** (coordinator ruling Q-B1, 2026-11-23; the LiteLLM spec withholds the LiteLLM team id from leads — *API routes*): `internal-admin`, `internal-org-admin` and `internal-auditor` see the linked LiteLLM team id; every other caller sees only "Linked" or "Not linked", and the id is not sent to their browser. The id, not the alias, because naming it would add a LiteLLM call per list read and the page adds no LiteLLM call of its own (*Membership* below; LiteLLM spec — LD34) (agent decision, 2026-11-23).
    - **Members** counts bound members only; pending invitations are on the team page's *Pending and stale access* (superseded 2026-11-27 by *Team page, round 4*, unit TM2: invites are rows of the member list) (agent decision, 2026-11-23). The rows are built per request by `lib/manage/team-list.ts` (server-only), for the in-scope teams only (the scope filter runs first, then the member reads; coordinator ruling Q-W1), never cached (Rule 60.10), sorted by team name. One in-scope check serves the list, the `?team=` redirect and the team page (coordinator ruling Q-W2).
    - **The team page (D-TM1, D-TM2).** `/dashboard/manage/team/[teamId]` holds every panel the single page had for the chosen team: the view tabs, the LiteLLM members and the access sections. A team outside the caller's scope, or an unknown id, is `404` with the same body as a missing team (Access Control — *Enforcement*). The team picker, the "Team admins — scope" dropdown and the "Visibility scope" dropdown are removed: the route gives the team, and the access sections take it as a prop. Settings → Access keeps its team and scope dropdowns.
    - **Department visibility on the team page** (coordinator decision Q-B2, 2026-11-23; reason: Settings is closed to leads, so a department lead lost the only place to edit its department's visibility): a caller with `editDepartmentVisibility` for the team's department also sees that department's *Visibility* panel (the setting and the cap) on the team page, through the existing 4R.4 route. A lead with only team scopes, or a lead of another department, does not see it; `internal-admin` and `internal-org-admin`, who already edit every department's visibility, see it too (agent decision, 2026-11-23, TM1 round 2). The Access Control permission matrix is unchanged; this keeps an existing grant reachable.
    - **Pending and stale access (D-TM3).** On the team page it lists that team's member invitations only, with their age and the stale mark; pending admin scopes stay in Settings → Access (superseded 2026-11-27 by *Team page, round 4*, unit TM2: member invites are rows of the one member list). The filter runs on the server: `GET /api/access/pending` and `GET /api/access/stale` take an optional `teamId` query (Zod), scoped as before — it narrows the caller's scoped teams to that one and keeps member invitations and affiliations only, never widening; an out-of-scope `teamId` answers an empty list; an empty `teamId` is `400` (agent decisions, 2026-11-23, TM1 round 2: a filter is a narrowing of a readable list, so it reveals nothing, and an empty value is malformed input) — and without it they answer as before (coordinator ruling Q-B3, 2026-11-23: a browser filter over the loaded pages could say "No pending invitations." while the team had some on a later page).
    - **Old links (agent decision, 2026-11-23; reason: the Organisation view, the team-config redirect and several journeys link to `?team=`, and a link must not break).** `/dashboard/manage/team?team=<id>` is a temporary redirect to `/dashboard/manage/team/<id>`, keeping `?view=`; a target outside the caller's scope is `404` there (the B2-3 redirect rule); an empty `?team=` is treated as no team (the list).
  - **Membership** (agent decision, 2026-11-16: the mock-up's member table carries the app membership — role, source "group mapping"/"manual", added date — and Settings → Access hands team membership to this page): the member list is the team's app affiliations with their pending and stale entries (the 4R.4 Members routes), joined with each member's LiteLLM spend and budget when the team is linked. Add and remove act on the affiliation through the existing 4R.4 routes and, where the team is linked and the operation is enabled, on the LiteLLM membership through the L4 routes; an SSO-managed member shows "Managed in Entra" and no remove. The page adds **no LiteLLM call of its own** (Rule 10): every write goes through an existing or L4 Route Handler.
  - **Lead's other team-scoped access actions** (agent decision, 2026-11-16: a lead no longer sees Administration, and the Access Control permission matrix is unchanged, so its team-scope admin grants and its team's visibility setting need a surface): on this page, for a caller whose scope allows it, the *Members* tab marks team admins with a grant/remove action (never on the caller's own scope) and a *Visibility* Panel shows the team setting with "limited by department" hints, both through the existing 4R.4 routes. Settings → Access keeps the same sections for `internal-org-admin` and `internal-admin`.
  - **Write controls arrive with L4** (as components; mounted on the interim team-config page until Slice B, *LiteLLM Page*). Edit budget, reset spend (`resetMemberSpend`, toggle default **off**, LD10) and the LiteLLM member writes are built with LiteLLM unit L4; until the operation is enabled for the caller the control is **absent, not dead** (*LiteLLM Page* — *Controls*).
  - **Confirm destructive actions** (decided 2026-11-16, user): reset spend and remove member open a `AlertDialog` that names the person and the effect — e.g. "Sets j.lee's spend to $0.00. Usage history, cost data and the audit log do not change." (reset-spend text amended 2026-11-24: superseded by D-RS9, *Reset any LiteLLM user*) — with Cancel focused first and the `destructive` confirm button; the bulk reset's dialog states the member count ("Resets spend for 12 members to $0.00. Recorded in the audit log."). Never a browser `confirm()`.
  - **Budget as a bar** (decided 2026-11-16, user): a thin `BudgetBar` under each member and team budget — neutral below 80%, warning from 80%, destructive at or above 100% — with the percentage as text beside it (colour is never the only signal; "No limit" when there is no budget). The member table toolbar gains a **"Near or over budget"** filter (≥ 80%).
  - **AWS-billed cost tile — not built (decided 2026-11-17, coordinator under the user's delegation):** a lead has no "AWS-billed cost" tile; least privilege, and AWS billing is account-level (Access Control — *Navigation and landing by role*).
- **Organisation** and **Users** (`/dashboard/manage/organisation`, `/dashboard/manage/users`): the LiteLLM *Organisation* and *Users* views unchanged in content (LiteLLM spec — *Views by role*), now their own routes. *Amended 2026-11-17 (D2, D15):* Organisation is the first tab of Management → LiteLLM and its old route redirects; Users becomes the app's people page (*Management improvements* below).
- **Audit** (`/dashboard/manage/audit`; agent decision, 2026-11-16: audit is an oversight read used by `internal-auditor`, who holds no configuration, so it sits with the other read views under Management rather than in Administration; one placement, the Settings entry redirects). One page with a **source filter** — *App* (the dashboard audit log, Access Control — *Audit log*) and *Gateway* (LiteLLM's audit, LiteLLM spec — *Audit*) — shown as a segmented toggle in the toolbar (nuqs `source`). It is **composition, not a merged store**: each source keeps its own route, permission and pagination, and a source the caller may not read is not offered. The Access review export is a page action for the roles that may export it. Viewing either source stays audited. Default source *App* when the caller may read it, else *Gateway*; with one readable source the toggle is not shown (agent decision, Slice B2, 2026-11-17). *Gateway on LiteLLM OSS (agent decision, 2026-11-18, unit LF1, D-LF2):* the audit log is an Enterprise endpoint, so the Gateway source shows "The LiteLLM audit log needs LiteLLM Enterprise" (to `internal-admin` and `internal-auditor`, the roles that read it), never "LiteLLM unavailable", which stays for a real outage (LiteLLM spec — *Audit*).

  **Audit, round 4 (unit AD1, 2026-11-27; user: "Pagination and
  search").** Both sources follow the page's date range (superseded
  2026-11-27: the Day field of the App source) and show newest first by
  default. One search box, "Search audit" (the one `SearchInput`; 500 ms;
  URL `q`), applies to the selected source. Under the table: **Previous**
  and **Next** with "Rows a–b" ("of n" on the Gateway source, where
  LiteLLM gives a total); 50 rows a page; the page is not in the URL
  (superseded 2026-11-27: "Load more"). When an App search stops at its
  scan limit the table's foot reads "Searched to <day>" with **Continue**.
  Below `md` the controls wrap and targets are 44px.

  | Test | Proves |
  |---|---|
  | T-AD4 | Previous and Next with "Rows a–b" on both sources; the search box and its URL parameter; the range; the empty and the "Searched to" states |
  | T-AD5 | E2E: page forward and back, search, both sources for `internal-admin` and `internal-auditor`; axe at 375px and desktop |
- **Accept a pending invite (unit INV1, 2026-11-18; Access Control — *Accept a pending invite*).** Each pending **member** invitation, wherever pending items show (the Team page access sections and Settings → Access), gets an **Accept** action for the callers of the matrix row. It opens a dialog listing the candidate identities (name, UPN, email; `internal-admin` and `internal-org-admin` may also search the directory), marks where the UPN and email differ from the invite key, takes a required reason, and confirms in an `AlertDialog` naming the person and the team (superseded 2026-11-27 by *Team page, round 4*, unit TM2: a confirmation named **Approve**, no directory search, no required reason). With no candidate the dialog says so and offers nothing to type (agent decision, 2026-11-18) (superseded 2026-12-01, unit AP1: with no candidate the dialog confirms and Approve adds the person without a sign-in).
- **Team page membership in B2** (agent decision, Slice B2, 2026-11-17: the joined member table needs a read that combines the 4R.4 affiliations with LiteLLM spend, which no route offers yet; reversible): the page shows the app membership (the Access *Members*, *Team admins*, *Pending access* and *Visibility* sections) and the LiteLLM membership (*LiteLLM members*, with `BudgetBar` and the "Near or over budget" filter) as separate panels. The single joined table described under *Membership* above is not built yet. ~~*Interim (coordinator, 2026-11-17, at L5b):* the view tabs and member search are built in unit B2b after L4b.~~ *Superseded 2026-11-17 by* **Team page views and links** *(B2b, below): the view tabs and the member search are built.* The joined member table is still not built; the separate panels are not the end state.
- **LiteLLM members with no app membership (unit RS1, user report 2026-11-18; coordinator decisions D6–D7).** *(Its single **Add to team** action, which always created an invite, is superseded by INV2, 2026-11-24: see the next bullet.)* A LiteLLM member of the linked team who is not a dashboard member of the app team has no `oid`, so it has no row actions (superseded 2026-11-19, RS2: it gains Reset spend and Reset budget, below). Its row shows a short muted note — "Not a member of this team in the dashboard — add them to reset or manage." — and, for a caller who may write members, an **Add to team** action that adds the person to the app team by email through the app-team members route (`POST /api/teams/[id]/members`, as the add-member dialog does; agent decision, 2026-11-18, RS1: the LiteLLM add route needs an `oid`, which this person does not have yet), shown when the members read returns `candidates` (writers only); it opens a confirm dialog naming the email and the team, with Cancel focused first, because the email comes from LiteLLM and is not verified (coordinator ruling R3, 2026-11-18; Access Control D27 precedent) (D6). Matching a LiteLLM member to an app member uses `user_id` or email **and** the identity link, and **an identity-link match takes precedence** over email and usage-identity matches so a row never shows the wrong person (coordinator ruling R2, 2026-11-18): a LiteLLM member whose `user_id` equals a team member's `litellmUserId` matches (D7, so the Team page and the RS1 dialogs find the same people).
  - **Placing a person by hand (unit INV2, 2026-11-24; Access Control — *Placing a person by hand*).** For a caller who may write members, each row carries a state (`signed-in`, `invited`, `unknown`) and the matching action: **Invite** (not signed in; by email), **Add to team** (signed in, no team; by `oid`) or **Approve and add** (an invite exists and the person has signed in; the accept dialog, which replaces the label **Accept invite**) (superseded 2026-11-27 by *Team page, round 4*, unit TM2: **Approve**). Each opens a confirm dialog naming the person and the team, with Cancel focused first. The accept dialog preselects a target only when exactly one candidate is exact (a UPN match or the LiteLLM link); the reason stays required. This supersedes RS1 D6's single **Add to team** action above, which always created an invite. Readers see no state and no action.
- *Superseded 2026-11-23 by* **List, then the team** *(unit TM1, above): the team page passes the route's team to the access sections as a prop; the `?team=` reading stays only as the fallback when no `teamId` prop is given — today Settings → Access, which has no `?team=`, so its sections open on the first listed team as before.* ~~**Access sections follow the page's team picker**~~ (agent decision, unit C1, 2026-11-17: the *Members* and *Visibility* sections used their own team choosers beside the page's, so the page had two): on the Team page they open on the team in `?team=` and follow it when it changes; an unknown `?team=` keeps the first listed team. Settings → Access has no `?team=` and is unchanged. The page has one team chooser.
- **Team page views and links (Slice B2b, agent decisions, 2026-11-17; reversible):**
  - **View tabs** *Members*, *Budgets*, *Keys* in `PageTabs` (the one `Tabs` component; *Component Inventory*), URL state `?view=` (nuqs, history push so Back steps through views); default *Members*. *Members* holds the LiteLLM members and the app-membership Access sections; *Budgets* holds *Budget and limits* (team spend left the Team page 2026-11-17, D7; "Spent this budget period" stays beside the budget, LD36); *Keys* holds the keys and *Models*. A view the caller cannot use is not rendered, and an unknown or hidden `?view=` falls back to *Members*. **Unlinked team, or LiteLLM `configured: false` (LD37):** only *Members* (no LiteLLM team, so no budgets or keys to show). ~~The team spend stays above the tabs.~~ *Superseded 2026-11-17 (user, D7): `TeamSpendPanel` is removed from the Team page for every role; the member sum with its coverage and member table is on *Team usage*.*
  - **Member search** on *Members*: a labelled search box ("Search members") filtering the loaded member rows client-side by name or email, case-insensitive; "No members match" when nothing matches. No new request. It covers the LiteLLM member rows (combined with "Near or over budget"); the app-membership Access sections keep their own lists.
  - **G1 — member daily spend:** on a linked team, each LiteLLM member row has a "Daily spend" action that opens that person's daily spend for the selected range, read through the existing `GET /api/litellm/users/[litellmUserId]` (a Lead for members of its linked teams in scope, org-admin, Admin, Auditor; LD23 cap applies). No new route or gateway operation. Unlinked teams' member-sum rows have no such action: that route scopes a Lead by linked LiteLLM team membership (deferred — `docs/future-improvements.md`, *Member daily spend on unlinked app teams*). Under the Organisation cap (LD23) the action is hidden, as on the Users page.
  - ~~**G2 — Organisation → team:** each *App teams* row links its name to `/dashboard/manage/team?team=<id>` (from 2026-11-23 a redirect to `/dashboard/manage/team/<id>`, unit TM1) for callers who may open the Team page (every Organisation reader may — admin, org-admin, auditor).~~ *Superseded 2026-11-25 (LP1, D-R3-4; user, Q-R3-1): the App teams table is removed from Organisation; the LiteLLM teams table links a linked app team's name to its team page.*
- **Team page, round 4 (unit TM2, 2026-11-27; user items 2–6).**
  - **One member list.** The Members panel lists members and pending
    invites. An invite row shows the email, the badge "Invited — not a
    member yet", the invite date (UTC) *(superseded 2026-12-01, Rule 20.15 / unit P5T: the Sydney date with its zone label)*, "Stale" after 30 days, and
    **Approve** and **Cancel invite** for a caller who may. The separate
    "Pending invitations" section is retired wherever it was mounted; an
    old `#pending-access` link opens the member list.
  - **Approve** is a confirmation dialog (Access Control — *Accept a
    pending invite*): no search box, no reason field.
  - **The Edit page**, `/dashboard/manage/team/[teamId]/edit` (agent
    decision D-R4-4; reason: four forms with their own save do not fit a
    dialog, and a page has a URL): `PageHeader` with the breadcrumb Team ›
    <name> › Edit, then one `Panel` each for **Details** (name and
    department; created teams; `internal-admin`, `internal-org-admin`),
    **Add member**, **Team admins** (the list with admin invites, Add
    admin, Revoke) (superseded 2026-12-01 by *Team leads from the member list*, unit TL1: the panel is **Team leads**, a pick from the members with Make team lead and Make regular member, no email field) and **Visibility** (Save). A panel the caller may not
    use is absent. The Team page keeps Summary, the member list with its
    row actions (Approve, Cancel invite, Move, Remove), Budgets and Keys,
    and has one button: "Edit team" for a caller who may write something
    on the Edit page, "Team settings" for a read-only caller. Superseded
    2026-11-27: the Edit team dialog of unit TP1 (its form is the Details
    panel) and the access sections under the Team page. The route is the
    missing page for a caller with no access to the team.
  - **A write shows its result without a reload** (the user, 2026-11-27;
    D-R4-5): after a create or a change on a Management page, every list
    on screen that the write affects re-reads. This holds for every
    Management page.

  | Test | Proves |
  |---|---|
  | T-TM5 | The Edit page: the missing page for a caller with no access to the team; a Lead in scope sees Add member, Team admins (superseded 2026-12-01 by unit TL1: Team leads) and Visibility and not Details; `internal-auditor` sees it read-only; every write is still decided by its route |
  | T-TM6 | After each write of the Team page and the Edit page, the lists on screen re-read without a reload |
  | T-TM7 | E2E: invite, see the row, Approve, see the member; the Edit page as an admin and as a Lead; axe at 375px and desktop |

  *Agent decision D-TM2c (2026-11-30, unit TM2; reason: the auditor holds no
  member, admin or visibility capability, so those panels would be empty):* on
  the Edit page `internal-auditor` sees only a read-only **Details** panel, on
  a created team; the button on the Team page reads "Team settings".
  - **Approve without a sign-in (unit AP1; user, 2026-12-01; Access Control
    — *Approve without a sign-in*).** The Approve dialog always ends in a
    decision. One candidate and several candidates: unchanged. No
    candidate: the text "<key> has not signed in yet. Approve to add them
    to <team> now. Nothing more is needed from them; they can sign in
    later.", an optional **Name** field (a visible label; empty means the
    email), **Cancel** and **Approve** (the one filled button). On `409
    CONFLICT` the dialog reads the candidates again and shows them. After
    the approve the invite row is a member row. A member, a People row and
    the user page of a person who never signed in show **Not signed in
    yet** as a row label (text, never colour alone) in the People table, not in the
    LiteLLM-only **Not signed in yet** panel, which holds only people known from LiteLLM. Settings → Access → Password
    users shows such a record with the status **No sign-in** and the
    actions Send setup link and Delete only. The same dialog serves the
    Team page, Management → Users and the LiteLLM members panel.

    | Test | Proves |
    |---|---|
    | T-AP10 | The dialog: no candidate shows the explanation, the optional Name and **Approve**, and posts `withoutSignIn`; `409 CONFLICT` reads the candidates again; one and several candidates are unchanged |
    | T-AP11 | E2E: an `internal-admin` and an `internal-org-admin` add an email, approve it with nobody signed in, and the row is a member with "Not signed in yet"; axe on the dialog at 375px and desktop. The lead in scope is covered at the integration layer (T-AP1, T-AP2; amended 2026-12-01, AP1 review round 1, W4) |
- **Delete team (unit TD1, 2026-11-27; Access Control — *Delete a created
  team*).** The Edit page ends with a **Delete team** panel for
  `internal-admin` and `internal-org-admin` on a created team: one
  destructive outline button; the dialog reads "Delete <name>? This cannot
  be undone." and, when the team is not empty, lists what is left and has no
  confirm button. After a delete the browser opens the team list.
- **Bulk reset** (agent decision, Slice B2, 2026-11-17): "Reset spend for all members" calls the existing per-member reset route once per member (each audited), shown only when `resetMemberSpend` is enabled; no new route and no LiteLLM call of the page's own.
- **Scope line and date range:** every Management page a scope narrows shows the `ScopeLine` (*Layout* — *Page frame*); the global date range applies to every Management page.

### Management improvements (2026-11-17)

*Added 2026-11-17 (user, management improvements items 1–5 and 9–16; units M1, M2, M3). Decisions D1–D7 and D14–D16a; user decisions are marked; the others are agent decisions (Rule 00.3). Roles: Access Control — *Navigation and landing by role*; LiteLLM data: LiteLLM spec — *Views as Management routes*. The budget reset request, its notifications and the reset counts (D8–D13) are specified by unit M4 in their own sections.*

- **LiteLLM area (D2, agent decision, 2026-11-17, under the user's Management order D1; unit M1).** `/dashboard/manage/litellm/<tab>` with route tabs on the one `Tabs` component (Rule 40.9), each a link with `aria-current="page"`, so Back steps across tabs: **Organisation** (`organisation`: the Organisation view, unchanged in content — LiteLLM spec — *Views by role*, App Teams spec — *Organisation view*), **LiteLLM teams** (`teams`: the team links with the D4a pickers — *amended 2026-11-18 (coordinator decision, M1 review): the Organisation tab's LiteLLM teams table and the links table cover the LiteLLM team list in M1; a separate list view is future work (`docs/future-improvements.md`)* *(built 2026-11-18 as unit LF1, D-LF3 below; the future-improvements entry was removed 2026-12-15, DC1)* — and **New LiteLLM team** for `internal-admin` only — the existing `POST /api/litellm/teams`), **LiteLLM users** (`users`: the D16a list; ~~with the D16 link states~~ *superseded 2026-11-18, LF1 D-LF4: the table has no linked-account column, the link state is in the user's detail*). *LiteLLM teams in this area (agent decision, 2026-11-18, unit LF1, D-LF3):* a "LiteLLM team" is a team that exists in LiteLLM (`listTeams`), linked or not; the LiteLLM teams table lists those only, and an app team with no LiteLLM team is not shown there (its spend source stays on the Organisation tab, App Teams spec — *Organisation view*) *superseded 2026-11-25 (LP1): the Organisation tab no longer lists app teams; a member-sum team's source and `open-team` row are on Cost by team → LiteLLM panel and Team usage*. Such an app team can still be chosen in the link form and in **New LiteLLM team** (admin only). `/dashboard/manage/litellm` redirects on the server to the first visible tab. Visible to admin, org-admin and auditor (read-only: no write control renders); a lead and a user get no item and every LiteLLM-area URL is the missing-page `404`. Each tab page authorizes itself per request; each section has its own Suspense and ErrorBoundary. Reason for routes over `?tab=`: the same as the Settings tabs (server authorization, deep links).
- **D4a — Team link pickers (agent decision, 2026-11-17; item 15).** In the team link form both ids are chosen from a list, never typed: "Team" lists every app team (registry teams and created teams, D5) by name, the id as secondary text; "LiteLLM team" lists every LiteLLM team by alias with its `team_id`. A team or LiteLLM team that already has a link shows "linked" and cannot be chosen (one-to-one). Both lists are searchable comboboxes (keyboard and screen-reader operable). The lists come from existing reads: app teams from `GET /api/access/org-units` (registry and created teams), LiteLLM teams from `listProxyTeams`, exposed as an additive optional `litellmTeams` (`{ litellmTeamId, alias }[]`) on `GET /api/litellm/team-links` (LiteLLM spec — *API routes*); no new LiteLLM operation and no new route. If the LiteLLM team list cannot be read, the form says "LiteLLM teams could not be loaded" and offers no free-text fallback. The server still validates both ids and answers `409` on a duplicate: the list is a convenience, never the control. Reason: typed ids were error-prone, and a picker cannot widen what the server accepts. *Re-linking (agent decision, 2026-11-18, M1): because a linked team cannot be chosen, changing a link is unlink, then link; the old single re-link write is gone from the form.*
- **Team usage (D7, user, 2026-11-17; units M1 (item), M2 (page)).** `/dashboard/team-usage`, third Usage item. *Until M2 lands the page, the item is hidden behind `TEAM_USAGE_ROUTE = false` in `lib/nav.ts` and is absent from `NAV_GROUPS`, so nothing links to a missing page; M2 sets it to `true` (coordinator ruling, 2026-11-18, M1). Done 2026-11-18 (M2 merge): `TEAM_USAGE_ROUTE = true`; in `NAV_GROUPS`.* It shows what the Team page's `TeamSpendPanel` showed: for a linked team the LiteLLM-reported team spend for the range, the daily spend and the `BudgetBar`; for an unlinked team the member sum with its coverage line and member table (App Teams spec — *Spend source*, *Member sum*), all labelled "LiteLLM-reported". It reads the existing `GET /api/litellm/teams/[teamId]` (no new route). A team picker (nuqs `team`) appears when the caller can open more than one team; for a lead it lists only the teams in its team scopes and the teams of its department scopes, and for a global reader (admin, org-admin, auditor read-only) every team, registry and created (MI-D7, coordinator decision, 2026-11-17, under the user's delegation: they already read every team). For a global reader on a linked team the page also offers the second figure "Sum of members" on request, with the *Why the figures differ* text (`include=memberSum`, App Teams spec — AT6); the Organisation tab's `open-team` row links here (`?team=<id>`) *superseded 2026-11-25 (LP1): the Organisation tab no longer lists app teams; a member-sum team's source and `open-team` row are on Cost by team → LiteLLM panel and Team usage*. A lead still sees no AWS-billed figure (decided 2026-11-17). The item and the page follow one flag, `teamUsage` (Access Control — *Navigation and landing by role*, MI-D7): the item is shown to every caller who may open the page, a global reader without a scope included, and absent (with the route `404`) for everyone else.
- **Where each role reads team spend after the change (D7, 2026-11-17).** One page per role for each figure, one route per figure (the user's reason for item 5: "it is already covered under usage options"; global readers on Team usage: MI-D7, coordinator decision, 2026-11-17):

  | Figure | admin | org admin | auditor | lead | user |
  |---|---|---|---|---|---|
  | An app team's LiteLLM-reported spend (linked: the LiteLLM team; unlinked: the member sum) | Cost by team → LiteLLM panel; Team usage (any team); ~~LiteLLM → Organisation (*App teams*)~~ *(removed 2026-11-25, LP1, D-R3-4)* | same | same, read-only | **Team usage**, for the teams in its scope | — |
  | "Sum of members" on a linked team (second figure), or on an `open-team` row | Cost by team → LiteLLM panel, on request; Team usage (the `open-team` link lands here) | same | same | — (LT28) | — |
  | Every LiteLLM team's spend | LiteLLM → Organisation (*LiteLLM teams*) | same | same | — | — |
  | A team's AWS-billed (Bedrock) cost | Cost by team → Bedrock panel; Team Detail | same | same | — (no AWS cost view) | — |
  | Combined (L6) | Cost by team, the three figures | same | same | — | — |
  | Team budget and "Spent this budget period" | Team → *Budgets* | same | same, read-only | Team → *Budgets*; Team usage (`BudgetBar`) | — |
  | Own usage | My usage | My usage | My usage | My usage ("Team lead is also a user", user) | My usage |

  ~~A global reader who also holds an admin scope gets Team usage for those teams as well.~~ *Superseded 2026-11-17 (MI-D7, coordinator decision under the user's delegation): a global reader gets Team usage for every team, with or without a scope.*
- **New team (D5, D6; unit M2).** On Management → Team, a **New team** button (admin, org-admin; absent for everyone else) opens a dialog: name (1–80 characters, trimmed) and department (a picker of the registry departments, `GET /api/access/org-units`) *(superseded 2026-12-02, DP1: the picker also lists the departments of created teams and ends with **New department…**)*. ~~On success the new team is selected in the team picker.~~ *Superseded 2026-11-23 (unit TM1): New team is on the list page and on success opens the new team's page.* A created team has no AWS account: Usage pages show "No AWS account", never `$0`; its LiteLLM spend is the linked LiteLLM team's, else the member sum. ~~Create only; rename and delete are in `docs/future-improvements.md`.~~ *Superseded 2026-11-25 (unit TP1, Q-R3-2, user): `internal-admin` and `internal-org-admin` rename and move a created team (Edit team, *Team page, round 3*); ~~delete stays in `docs/future-improvements.md`~~ (delete built 2026-11-27, unit TD1; the future-improvements entry was removed 2026-12-15, DC1).*
- **New team and Team details, new department (unit DP1, 2026-12-02).**
  The Department select's last choice is **New department…** (everyone who
  can open the dialog may use it, DP-D5); it shows one **Department name**
  field, and with no department at all the name field shows at once. The
  dialog description gains: "A team does not need an AWS account." The
  department a created team may be in is no longer limited to those an AWS
  account has (superseded 2026-12-02: *New team (D5, D6; unit M2)* above,
  "a picker of the registry departments"; the picker lists the departments
  of accounts and of created teams).
- **Users (D15, agent decision, 2026-11-17; unit M3).** Management → Users holds the **people list** (name, email, sign-in method, team, LiteLLM link state; `GET /api/identities/directory`, Access Control — *API routes*) ~~and the existing user search~~ (superseded 2026-11-24, unit US1: *The users table* below), plus one **Add user** action that composes existing writes as steps: (1) pre-SSO only, create a password user (`POST /api/password-users`, `internal-admin`, recent authentication, setup link shown once); (2) optionally, a team: a pending member by email through the Members route (`POST /api/teams/[id]/members`); (3) optionally, a LiteLLM user link (D16). A step is shown only to a caller who may do it, so an org-admin sees steps 2 and 3, and under Entra step 1 is absent (a person is never created in the app; they appear at first sign-in). No new user store and no new permission. Reason: every step already exists; composing them gives one entry point without widening any write. (agent decision, 2026-11-18, unit M3: the Add user dialog runs steps 1 and 2 in order in one submit and treats step 3 as the row's LiteLLM link action, because a freshly created password user has no identity to link until first sign-in; the step flags come from `addUserStepsFor` on the server from the effective roles; *Create and link* on this page follows the edition, shown unless `APP_ENV` is `prod`, and the route's toggle gate still answers.)
- **The users table (unit US1, 2026-11-24; user items 8, 9, 10, 2026-11-18; D-US1, D-US2, D-US3, D-US4, D-US5, D-US5a, D-US2a, D-US3a).** Management → Users opens on the **People** table. The page's separate *Search LiteLLM users* section is removed (the D15 line above marks its user search superseded, 2026-11-24, US1, D-US1); the same lookup stays on Management → LiteLLM → *LiteLLM users*, for the same three roles. The People panel carries its own search box in its header (the *LiteLLM users* tab is the pattern): debounced, at least 2 characters, at most 10 matches by name, email or UPN through `GET /api/identities/directory?q=` (Access Control — *API routes*); while a search is active the table shows the matches, without paging. Columns: name, email, sign-in method, team, **Created** (the record's `createdAt` as a UTC date) and **Last sign-in** (`lastSignInAt`, UTC date) *(superseded 2026-12-01, Rule 20.15 / unit P5T: rendered in Australia/Sydney with the zone label)*, and the LiteLLM link state; an empty value is "—" everywhere on the page (Created on a record written before US2 included). Name, email, Created, Last sign-in and team are sortable: the sort runs on the server (`sort`, `dir`), lives in the URL (nuqs `sort`, `dir`; default name ascending) and a sort change returns to the first page. Each sortable header is the shared `SortableHeader` (`components/tables/`; D-US4, reused by SRT1): a button inside the `th`, which carries `aria-sort` (`ascending`, `descending`, or `none`), with a Lucide arrow that is not the only signal. Each row's name links to `/dashboard/manage/users/[oid]` (the user page; D-US5). Over 2,000 people the panel says the list is truncated. The row actions (Add user, Link, Unlink, Reset spend) are unchanged for each role, and the Add user steps keep following the sign-in mode (`addUserStepsFor`; D-US5a, unchanged by US1). Reason: the user asked for the table first, a created date and server sorting; a server sort over a bounded list keeps paging correct.
- **Sorting in the other tables (unit SRT1, 2026-11-24; user item 10, 2026-11-18; D-SR1, D-SR2).** A table a person scans by column sorts with the one `SortableHeader` (`components/tables/`, `sortKeys` per table; no second header component). Tables paged by the server sort in the API: Management → LiteLLM → *LiteLLM users* (email and spend; spend is not offered when per-user cost is hidden or capped, LD23; with no sort the page keeps LiteLLM's own order) and the audit log, app and gateway sources (time, both directions, newest first on the gateway source and oldest first on the app source by default, as today; superseded 2026-11-27 by *Audit, round 4*, unit AD1 / D-R4-12: newest first on both sources). Fully loaded tables sort in the browser: the team list, the LiteLLM teams tab and the AWS accounts registry; the order is stable (ties keep the server's order) and survives a refetch, and a lead's team list offers no sort on a column a lead does not see. The sort lives in the URL (nuqs `sort`, `dir`) like the users table. No new read and no new permission (D-SR2). Reason: a person scans these tables by column; a server sort keeps paged lists correct, and a browser sort of a fully loaded list needs no new read.
- **The user page (unit US2, user item 16, 2026-11-18; D-US6–D-US11).** `/dashboard/manage/users/[oid]` shows one person; each row of the people list links to it (US1). It is open to `internal-admin`, `internal-org-admin` and `internal-auditor`; anyone else, and an unknown `oid`, gets the missing-page `404`.
  - **What it shows (D-US6).** Name, email, UPN, how they sign in, created and last sign-in; linked accounts (usage identities and aliases, and the LiteLLM user link); team and role (member or lead). The data comes from one read, `GET /api/identities/[oid]` (Access Control — *API routes*).
  - **Blocks by role (D-US11, D-US12; R5: each block follows the capability that guards it in Settings today).** Usage identities and aliases: admin edits (`identityLinks`), auditor and org-admin read. Global roles: admin edits (`roleGrants`), never its own; auditor and org-admin read. The org-admin read is **the user's decision for this page only** (D-US11, 2026-11-23: "Yes"; wider than Settings, where an org-admin sees neither; the write routes stay `internal-admin` only and the `roleGrants` and `identityLinks` capabilities are unchanged). A password user's SSO reference and "Signs in with SSO since" follow `passwordUsers` (admin and auditor read; an org-admin sees only "Signs in with a password"; D-US12). A block a caller may not see is absent from the page and from that caller's response. The LiteLLM link and **Unlink** follow the LiteLLM user links (admin and org-admin edit, never their own; auditor reads); **Reset spend** opens RS1's dialog for admin and org-admin; moving or removing the team membership and granting or revoking lead follow `moveMember` and `teamAdmins` (admin and org-admin edit, auditor reads). On one's own page there is no role edit and no link write.
  - **Every edit uses a route that exists (D-US7),** with that route's own rules; the page adds no permission, and a caller sees only the actions they may use.
  - **Name and email (D-US8).** For an SSO person they come from Entra at every sign-in and are read-only with that note. For a password user the **name** is editable (`PATCH /api/password-users/[email]` with `displayName`, `internal-admin`, audited); the email is their sign-in key and is not editable — remove and add the user (user, 2026-11-18).
  - **No LiteLLM user or member is created or removed here (D-US9);** the LiteLLM actions shown are Unlink and Reset spend *and Link, for a match or an existing user (2026-11-25, UP1, D-R3-13; Link to an existing user was already there, D-US7)*.
  - **Sign-in modes (D-US10; user, 2026-11-18).** The page shows how the person signs in. For a password user it also shows, read-only, the SSO reference (expected UPN, expected Entra id) and, once bound, "Signs in with SSO since <date>". Password reset, disable and delete (the TOTP reset was removed 2026-11-27, D38) stay in Settings → Access → *Password users*, which the page links to (for the callers who see that section).
  - **Agent decisions (2026-11-24, US2 red; reversible).** The read carries the `version` each existing write route needs (the membership, the LiteLLM link — `0` when none —, each lead scope and each role grant), so an edit sends the version it was shown and a stale one is `409` as today. **Make team lead** targets the person's member team (`POST /api/teams/[id]/admins`); a person with no team has no such action, and department scopes are granted in Settings → Access as today. "Signs in with SSO since" shows the UTC date (`YYYY-MM-DD`, the format of the other dates on the page) *(superseded 2026-12-01, Rule 20.15 / unit P5T: every instant on the page, this one included, is a Sydney date with its zone label)*. The page and the route share one server-only builder (`lib/manage/user-detail.ts`). The read lists each global role grant with its role, grant date and version, not its free-text reason (the reason stays in the audit log and Settings → Access → *Role grants*). A password user already bound to SSO is not renamed here (`409`, as enable and disable; the name then comes from Entra). An identity with no stored `createdAt` (items written before it was recorded) shows "unknown". The name edit trims the value, refuses control characters, takes the password user's `version` (the read carries it when the name is editable; a stale one is `409`), and audits the old and new name; it is not offered for a password user already bound to SSO (coordinator rulings Q-B1 and R1, 2026-11-24). An identity's `createdAt` is written once, at its first sign-in (`if_not_exists`), and kept by later sign-ins (coordinator ruling Q-B2, 2026-11-24). **Make team lead** grants the scope to that exact person on their member team by sending the identity's `oid` (`POST /api/teams/[id]/admins` with `{ oid }`: a real grant now, through the route's existing permission, scope and own-identity checks and its one audit record) — never an email or UPN, which that route turns into a pending item and which another identity could match (coordinator ruling R2 (a), 2026-11-24, superseding the same day's "UPN for an Entra identity" wording, because a UPN created a pending lead instead of a lead; the "no Make team lead without a UPN" rule goes with it). A missing `createdAt` or last sign-in shows "unknown" (and "Never signed in" for a missing last sign-in). The page decodes its `[oid]` segment once before validating it (`parsePageIdParam`), because Next passes page params percent-encoded while Route Handlers get them decoded; a password user's `local:<uuid>` oid would otherwise be `404` (agent decision, 2026-11-24, US2 round 2; the route keeps its decoded value and does not decode again). The other dynamic pages have no reserved characters in their ids today.
  - **Known limits (coordinator rulings, 2026-11-24).** (1) A role grant that needs recent authentication, started on this page with Entra, returns to Settings → Access → *Role grants* after "Confirm it's you" (the existing step-up return, Access Control — *Recent authentication*); returning to the user page is future work (`docs/future-improvements.md` — *Step-up return to the user page*). (2) The rule that a person never edits their own global roles is enforced in the page only (the `allowed` flags of the read); `POST /api/role-grants` has no server-side self rule today, while the last-admin invariant stays atomic (Access Control — *Enforcement* item 8). A server-side self rule is future work (`docs/future-improvements.md` — *Server-side self rule on role grants*).
  - **Deleting is not erasing (user, 2026-11-18).** Deleting a password user or removing a link leaves usage rollups, the budget-reset ledger, audit records and LiteLLM spend untouched.
- **Users, round 4 (unit UP2, 2026-11-27; user items 6–10).**
  - **Add user** ends in its result view or a visible error, never
    silently. In password mode the person is in People at once (Access
    Control — *Identity at creation*) with "Setup pending" beside the
    sign-in method until the password is set, and in the chosen team as a
    member. In SSO mode the result links to the team, where the invite
    shows in the member list.
  - **Not signed in yet** has a search box (the one `SearchInput`; 500 ms;
    "No one matches." when empty). A row whose email has a password user
    shows "User added — setup pending" and no Add user button.
  - **The sync dialog** pages each group: 25 rows, Previous and Next,
    "1–25 of n" (superseded 2026-11-27: "Show more"). A skipped row states
    its reason; "LiteLLM admin user" carries a `FieldHelp`: "LiteLLM admin
    users are linked only to the person with the same email, and the
    service user never: a link shows their spend and keys to the linked
    person." (amended 2026-12-09, Access Control LK-D1; previously "…are
    never linked…")
  - After Add user, Invite, Remove, the sync's Apply and a LiteLLM link
    change, People and "Not signed in yet" both re-read.

  | Test | Proves |
  |---|---|
  | T-UP15 | The sync dialog pages each group; a skipped row states its reason; the help text on "LiteLLM admin user" |
  | T-UP16 | After Add user, Invite, Remove, Apply and a link change, People and "Not signed in yet" both re-read |
  | T-UP17 | E2E (password mode): Add user from People and from a "Not signed in yet" row — the person is in People and in the chosen team, the row is gone; axe |
- **Sync from LiteLLM (user, 2026-11-18: "the user from litellm must be sync to management users"; unit SYNC1; Access Control — *LiteLLM user sync*; the sign-in modes there apply).** Management → Users has a **Sync from LiteLLM** button for admin and org-admin, absent when `syncLiteLLMUsers` is off. It opens a dialog that loads the preview and shows: the counts (to link, to add as pending, already linked, skipped, memberships to add), the rows by outcome with the first 25 of each and "Show more" (superseded 2026-11-27 by *Users, round 4*, unit UP2: pages of 25 with Previous and Next), each skip with its reason in words, and the drift list. **Apply** runs it and shows the result per outcome; **Continue** appears while changes remain. A truncated plan says so and cannot be applied (agent decision, 2026-11-18, review change V1). The result names the people the sync did not place (`multiple-teams`, `other-team`, no linked team), with a link to the Users list. "LiteLLM not configured" and "A sync is already running" are states, not errors. The error states are `PLAN_CHANGED` ("The plan changed — review it again"), `SYNC_RUNNING` and `PLAN_TRUNCATED`. The primary button is **Apply**; one per view. The dialog's text calls the dashboard-side deletion "clean-up of dashboard placeholders"; it never says LiteLLM users are removed, because the sync never writes to LiteLLM.
  - **Not signed in yet.** People known only from LiteLLM are listed in their own panel, **Not signed in yet** (a person approved without a sign-in is a People table row labelled "Not signed in yet", never in this panel; Access Control — *Approve without a sign-in*, 2026-12-01), under the People table, read from `GET /api/identities/pending-links` (admin, org-admin, auditor), with their email, LiteLLM user id and, when set, the team they will join; admin and org-admin can **Remove** one. *Reason (combined plan, 2026-11-18): unit US1 rebuilds the People table and its route in the same wave, so these people are not rows of that table.* A person removed from LiteLLM who is already linked shows "Not in LiteLLM" and keeps the link. The per-person actions of this panel (**Invite**; **Add user** without SSO, with the hint "Add them as a user to let them sign in") belong to unit INV2 and follow the sign-in mode (Access Control — *The two sign-in modes*, SM6). *INV2 (2026-11-24):* with SSO the row offers **Invite**; without SSO it offers **Add user** (the existing dialog, email filled in, `internal-admin`) and **Invite** with the hint "Joins at first SSO sign-in". On the People table and the user page, the same row actions as the Team page (**Invite**, **Add to team**, **Approve and add** (superseded 2026-11-27 by *Team page, round 4*, unit TM2: **Approve**)), from one set of components; **Add to team** opens a team picker that lists only the teams the caller may add members to. The sync result links to the Users list filtered to the unplaced people.
  - **Skip reasons, in words:** `no-email` "No email in LiteLLM"; `duplicate-email` "Two LiteLLM users have the same email"; `ambiguous-identity` "Ambiguous: two dashboard users share this email, or the Entra id and the email point at different people"; `privileged` "LiteLLM admin user"; `service-user` "Service user"; `claimed` "Already linked to someone else"; `identity-linked-elsewhere` "Already linked to another LiteLLM user"; `own-identity` "Your own user"; `multiple-teams` "In more than one team linked to LiteLLM"; no linked team "Not in any team linked to a LiteLLM team"; `other-team` "Already in another team"; `removal-guard` (a run note, not a person: "Clean-up paused: too many placeholders would be removed"; agent decision, 2026-11-24, wording only). *Agent decisions (2026-11-24, unit SYNC1 G-ui; reasons in brackets):* the wording of `duplicate-email`, `ambiguous-identity`, `claimed`, `multiple-teams` and the no-linked-team case above is the dialog's [the component tests match "same email", "ambiguous"/"different people", "already linked to someone" and "more than one team"]; **Continue** re-reads the preview and applies against the new plan hash [the first batch changes the plan, so the old hash would answer `PLAN_CHANGED`]; the dialog parses the plan and the result strictly with the shared `LiteLLMSyncPlanResponseSchema` and `LiteLLMSyncResultSchema` (Rule 10.4; supersedes the loose row parsing) and takes every person's email from the preview by LiteLLM user id [result rows carry no email in the shared schema]; Remove in **Not signed in yet** has no confirm dialog [a pending link is a placeholder the next sync recreates]; the sync button sits in the People panel's actions, rendered from one server-computed `canSync` prop on `UsersPeoplePanel` (supersedes the header-actions placement, 2026-11-24; the route still decides the write).
- **LiteLLM users tab (D16a, agent decision, 2026-11-17; item 16; unit M3).** Opens on a **list** with one filter, **All users** or **Members of one team** (a team picker), and the search box, which narrows the list. Columns: user, email, spend, budget and teams (as the search shows today); ~~and the D16 link state~~ *superseded 2026-11-18, LF1 D-LF4*. *All users* pages through LiteLLM's user list on the server, 25 a page (`searchUsers` with no search text; LiteLLM spec — *Reads*); never "load everything". *Members of one team* ~~lists the app team's members (the affiliations)~~ *superseded 2026-11-18, LF1 D-LF3*: the picker lists LiteLLM teams only (D-LF3), and a picked LiteLLM team lists its members: through the stored link to an app team when there is one (the app team's members, each with their LiteLLM user through the stored link, else the email lookup), else the proxy-team members read (`GET /api/litellm/proxy-teams/[litellmTeamId]/members`, RS2); a member with none is "not in LiteLLM", never `$0`; for a linked team the LiteLLM team's own members are listed too, so an orphaned LiteLLM member is visible. Per-user cost stays hidden under the Organisation cap (LD23). The reads stay inside the LD34 call budget. Management → Users is about app users; this tab is about LiteLLM users (the two pages differ on purpose). (agent decision, 2026-11-18, unit M3: ~~the tab reads the caller's `oid` and claim roles from `GET /api/me` to hide the link controls~~ *superseded 2026-11-18 (coordinator ruling F1, M3 review B3):* the link controls follow the server-computed `mayLink` of `GET /api/litellm/users` (effective roles: claims plus stored grants, Access Control — *Enforcement* item 1); `GET /api/me` supplies only the caller's `oid`, for the own-row rule (no controls while it is unknown); *Create and link* follows the list response's `enabledOperations` (`createUser`, already edition-gated; from unit LW1, 2026-11-18, also absent when SSO is enabled, user: create and link "only when SSO is not enable"); the list is page-numbered with Previous and Next.) *LF1 decisions (agent decisions, 2026-11-18, unit LF1; reasons from plan 2026-11-18 §3 LF1):* **D-LF3 (items 4, 5)** — a "LiteLLM team" is a team that exists in LiteLLM (`listTeams`), linked or not. The team picker of *Members of one team* and the LiteLLM teams table list those only; an app team with no LiteLLM team is not shown there (its members stay on Management → Team, its spend source stays on the Organisation tab) *superseded 2026-11-25 (LP1): the Organisation tab no longer lists app teams; a member-sum team's source and `open-team` row are on Cost by team → LiteLLM panel and Team usage*. An app team with no LiteLLM team can still be chosen in the link form and in **New LiteLLM team** (admin only). RS2's members action and panel stay on every remaining teams-table row. Reason: the page is about LiteLLM; the Organisation view's two tables are the precedent. **D-LF4 (item 15)** — the table has no linked-account column; each row keeps its buttons (Link/Unlink for admin and org-admin, never on one's own row; RS2's *Reset spend* on every row). The linked account and its link state are shown in the user's detail (the selected user's panel). Reason: the column duplicated the detail and crowded the row. **D-LF1 (items 2, 3)** — one response schema per route, exported from `packages/shared` and parsed by both the route and the client (Rule 10.4; *narrowed by FX1, 2026-11-25:* a client may parse with a projection that accepts every route-valid answer, see *LiteLLM client requests*); the all-users list and the search do not share one URL with two shapes: if they share a URL, the search has its own response schema and query key. A field LiteLLM may omit (for example a user's usage, spend and budget fields on `/user/info`) is optional or nullable in the gateway schema, and the usage section renders an absent value as "—", never an error. Reason: both defects were a client schema that did not match what the route returns. D-LF2 (the audit read's Enterprise state) is in the LiteLLM spec — *Audit*. *LF1 implementation decisions (agent decisions, 2026-11-24, unit LF1, part G1; reasons in brackets):* **(a) Item 2's cause** — LiteLLM's `/user/info` types the `keys` and `teams` rows as open objects, and the gateway's key-row schema required `token`, so one key row without it failed the whole read (`503`, "expected string, received undefined" at `keys[0].token`); a row without a token hash is now left out of that read (it cannot be shown or acted on), and `user_info` is an open object or `null`, so `spend`, `max_budget` and `user_email` may all be absent. **(b) Absent spend** — the user detail route answers `spend: null` when `user_info` carries none (the schema is `number | null`, optional; never an invented `0`; `maxBudget` stays `null`, "No limit"); under the Organisation cap both are omitted (LD23). The client shows `null` as "—" and an omitted value as the cap's hidden text. [Two states, two texts: not reported is not hidden.] **(c) The picker's LiteLLM teams** — they come from `GET /api/litellm/org` (`litellmTeams`: `alias`, `litellmTeamId`, `linkedAppTeam`), the route that already lists LiteLLM teams, linked or not, for the global readers who see this tab; no new route. A linked team asks `GET /api/litellm/users?team=<app team id>`; an unlinked one asks the proxy-team members read and filters its members by the search text in the browser (that read has no search). Rows of the proxy-team read carry no link data and no write flag, so they show no link buttons (fail closed). **Reset spend there (LF1 F1, agent decision 2026-11-24):** the page passes the server capability (`editTeamLinks`: admin and org-admin, as the teams table's members panel gets `canEdit`) as the `canReset` prop, so a LiteLLM team with no app team keeps Reset spend for those roles (RS2: every row), the auditor none, never on one's own row, absent when neither reset operation is on. Reason: the members read carries no write flag, and RS2 puts Reset spend on every row. An empty value reads "—" (never "-"). **(d) Search rows** (`GET /api/litellm/users?q=` without `team=`) answer the search shape (`LiteLLMUserSearchResponseSchema`, now with `mayLink`, `false` when absent) and carry no link data and no paging: the tab shows no Previous/Next for a search, and a search row's detail has no linked-account line; Reset spend stays on a search row when `mayLink` is true (RS2), except on the caller's own row. **Own row on search (agent decision, 2026-11-24, LF1 review round 1):** Reset spend is hidden on the caller's own row everywhere (list, proxy-team members, search); a search row carries no app person, so the search answer carries `callerLitellmUserId` (the caller's stored LiteLLM user link read per request, never cached, `null` when unlinked) and the row whose LiteLLM user id equals it is the caller's. Reason: consistency with the other views; the server still refuses a self reset. `include=links` is removed from the route. *Superseded 2026-11-25 (LP2, D-R3-8): the selected user's in-place detail ("User usage" under the table) is replaced by the LiteLLM user page; T-LF1 and T-LF5 hold on the page (see LiteLLM users tab, round 3).*
- **Create and link follows the gate (unit LW1, user, 2026-11-18: create and link "only when SSO is not enable"; LiteLLM spec — *`createUser`*).** The "Create and link" button is absent whenever `createUser` is unavailable: on the *LiteLLM users* tab and on the Management → Users people rows, from the list response's `enabledOperations` (Enterprise, a switch turned off, or SSO enabled). In Settings → LiteLLM the `createUser` operation shows the state "Not available with SSO" with its switch disabled when SSO is enabled; who may switch is unchanged (LD24). *Add member* and *Remove member* are unchanged. *Renamed 2026-11-25 (UP1, D-R3-11, user): the button reads "Create LiteLLM user" (superseded: the label "Create and link"); the gate is unchanged.*

*Tests (T-LF1–T-LF5; source: this section, plan 2026-11-18 §3 LF1).*

| Test | Proves |
|---|---|
| T-LF1 | Item 2: a LiteLLM user with no usage fields renders the usage section with "—" and no error |
| T-LF2 | Item 3: the search response parses with the schema the route exports; a contract test fails when a client schema differs from its route's (*narrowed by FX1, 2026-11-25:* or is not a projection that accepts a route-valid answer; see *LiteLLM client requests*); the lead's search rows are still filtered server-side after the LiteLLM call, and per-user cost stays hidden under LD23 |
| T-LF3 | Item 14: OSS shows the named Enterprise state; an outage shows "LiteLLM unavailable" |
| T-LF4 | Items 4, 5: an app team with no LiteLLM team is absent from the dropdown and the table, is still choosable in the link form and in New LiteLLM team, and RS2's members action stays |
| T-LF5 | Item 15: no linked-account column; the detail shows it; RS2's Reset spend and Link/Unlink stay |

- **LiteLLM client requests (unit FX1, user report 2026-11-25; D-R3-16,
  D-R3-18).** A client asks a LiteLLM route with the query that route
  requires and parses the answer with the schema that route answers with
  for that query (D-LF1). Three places did not: Cost by user parsed the
  list answer of `GET /api/litellm/users` with the search schema; the user
  detail and the "Members of one team" picker sent no date range to routes
  that require one. The contract test renders every component that requests
  `/api/litellm/**` and checks both the query and the schema; a component
  that is not covered fails it. An e2e stub for a route with a required
  date range answers `400` without one. A client may parse with a narrower
  schema than the route's (a projection of a few fields, such as the
  Users page's `enabledOperations` read) when that schema accepts every
  answer the route's schema accepts; the contract test proves it by
  parsing a route-valid answer with the client schema (agent decision,
  FX1, 2026-11-25: a projection cannot fail on a valid answer, which was
  the defect, and requiring the same object would edit files of other
  units for no behaviour change).

  | Test | Proves |
  |---|---|
  | T-FX1 | Cost by user: a list-shaped answer renders the LiteLLM users; spend is "Hidden" under the cap |
  | T-FX2 | The user detail request carries the URL date range; the detail renders |
  | T-FX3 | The team picker request carries the URL date range; the picker lists the teams |
  | T-FX4 | For every component request to `/api/litellm/**`: the query parses with the route's query schema and the client schema is the route's for that query, or a projection that accepts a route-valid fixture; an uncovered caller fails the test |
  | T-FX5 | E2E, stubs that refuse a missing date range: click a user, choose "Members of one team", open Cost by user — no alert |

- **LiteLLM teams tab, round 3 (unit LP1, user, 2026-11-25; D-R3-5,
  D-R3-6; Q-R3-1, user, 2026-11-25: remove the whole App teams table from Organisation).** "Search teams" is a `SearchInput` and filters the team links
  and the LiteLLM teams table by team name, alias and id, case-insensitive,
  in the browser; "No matching teams" when nothing matches. Each LiteLLM
  team's name links to its page. **Budget resets column (user, 2026-11-26, LP1 review):** the every-team budget reset request count (MG-D10) that lived in the removed App teams table moves to a "Budget resets" column on the LiteLLM teams table, for `internal-admin`, `internal-org-admin` and `internal-auditor` only: a linked team shows its app team's count for the URL range (`GET /api/budget-resets`, read per request), an unlinked team "—".
- **LiteLLM team page (unit LP1, user, 2026-11-25: "a page with the team
  info, spent, members, team lead name"; D-R3-7, D-R3-9).**
  `/dashboard/manage/litellm/teams/[litellmTeamId]`, for `internal-admin`,
  `internal-org-admin` and `internal-auditor`; anyone else, and an unknown
  id, gets the missing page. It shows: alias and id; spend and budget with
  a `BudgetBar` and the budget's reset time; the models; the members (the
  existing members read, at most 200, with Reset spend and Reset budget
  where RS2 gives them); and the linked app team with its lead names, or
  "Not linked to a dashboard team". Read: `GET
  /api/litellm/proxy-teams/[litellmTeamId]` (LiteLLM spec — *API routes*).
  Under the Organisation cap spend and budget are omitted. A breadcrumb
  leads back to the tab.
  *LP1 agent decisions (2026-11-26; reasons in brackets):* **(a)** the
  page checks the caller's role before it asks whether the team exists, and
  asks only through `getTeam`: when `getTeam` is off (LD19), LiteLLM is not
  configured or the app is in open mode (LD37) it makes no call and renders
  the panels' own states; only a LiteLLM `404` is the missing page, an
  outage shows the panels' unavailable state [a caller without access never
  learns whether a team exists, and an outage is not a missing team]. **(b)**
  `budgetResetAt` is LiteLLM's `budget_reset_at` when it parses as a date,
  else `null`, with an unparseable value recorded on the span and never
  shown [one source, no raw value in the UI]. **(c)** Not configured: the
  read answers `200` with `alias: null`, no spend or budget, `memberCount: 0`,
  `models: []`, `budgetResetAt: null` and the stored link still resolved
  [LD37: no call, and the link is the app's own data]. **(d)** Lead names
  are the linked app team's team-scope Leads (App Teams — *Lead in scope*),
  each by display name, else email. **(e)** A team with a budget but no reset time shows "Budget resets: Not set" [an absent value is named, never left blank].

  | Test | Proves |
  |---|---|
  | T-LP1 | "Search teams" has the magnifier and a visible label; typing filters both lists by name, alias and id; "No matching teams" |
  | T-LP2 | Organisation shows no App teams table and no "Rows overlap" sentence; `appTeams[]` is still in the route's answer; a linked app team's name links to its team page |
  | T-LP3 | The new read: role table (admin, org-admin, auditor `200`; lead `403`; member `403`; unauthenticated `401`); unknown id `404`; invalid id `400`; `getTeam` off → `403` before any call; LD23 omits spend and budget; no key and no secret in the answer |
  | T-LP4 | The page: summary, `BudgetBar`, members, linked app team and lead names; an unlinked team says so; an unknown id and a lead get the missing page |
  | T-LP5 | The team names in the teams tab and the Organisation table link to the page; E2E per reading role; axe at 375px and desktop |

  **Name and spend over time (unit LP3, 2026-11-26; user).**
  - The breadcrumb's last item is the team's **alias**, else the id (a
    LiteLLM team has no email). The name is resolved on the server by the
    page's existence check (`proxyTeamExists`, the one `getTeam` call it
    already makes), so it is right on first paint; where that check makes
    no call (open access mode, not configured, the operation off) or the
    call fails, the item is the id. One line, truncated, the full value in
    `title`. The id stays in Summary. Superseded: the id as the
    breadcrumb's last item.
  - A **Spend over time** panel stands between Summary and Members: the
    shared `SpendTimelinePanel` (*Component Inventory*), fed by
    `GET /api/litellm/proxy-teams/[litellmTeamId]/daily` for the URL
    range. It has its own Suspense and ErrorBoundary: a failed daily read
    leaves the other panels up. It is absent while the cap hides cost.

  | Test | Proves |
  |---|---|
  | T-LP14 | The breadcrumb: the alias, else the id; the id where the check makes no call or the call fails; truncated with `title` |
  | T-LP16 | The panel stands after Summary, is absent under the cap, and a failed daily read leaves Summary, Members and the link panel up (and, on the user page, the panel stands where the "Daily spend" table stood and is absent under the cap) |

- **LiteLLM users tab, round 3, and the LiteLLM user page (unit LP2, user,
  2026-11-25: "in a new page, no under the user table, also if is linked to
  any app user and team"; D-R3-8, D-R3-9).** "Search users" is a
  `SearchInput`; a term of one character shows the hint "Type at least 2
  characters" (the search starts at two; the user, 2026-11-25: "should
  display results"), and a term that matches nothing shows "No users
  found". The user cell of each row links to
  `/dashboard/manage/litellm/users/[litellmUserId]`, for the same three
  roles; the detail that opened under the table is removed (superseded:
  the in-place "User usage" detail of M3 and LF1). The page shows: user id
  and email; spend and budget; daily spend for the range; the combined
  figure (L6); the user's LiteLLM teams, each a link to its page; and the
  linked dashboard person with their team (a link to the user page), or
  "Not linked to a dashboard user". Reset spend and Link / Unlink are there
  for the callers who have them on the tab today. The user page's LiteLLM
  block and the Team page summary link to these pages for the three roles
  only. A lead keeps the member dialog on its Team page (G1).
  *LP2 agent decisions (2026-11-26; reasons in brackets):* **(a)** the page
  checks the role before it asks whether the user exists, through `getUser`
  only, with no call when `getUser` is off, LiteLLM is not configured or in
  open mode; only a LiteLLM `404` is the missing page, and an outage keeps
  the page with a span event [as the LiteLLM team page, LP1 (a)]. **(b)**
  `teams[]` and `appUser` are in the answer under the Organisation cap too
  [they are links, not cost; LD23 hides cost only]. **(c)** `appUser.name`
  is the display name, else the email, else the `oid`; `appUser.email` is
  the stored identity's email, else the first usage identity that is an
  email, else empty [the person's own record first, never a LiteLLM value].
  **(d)** The page's Unlink reads the link version from
  `GET /api/identities/[oid]` [the detail read carries no version; the write
  keeps its optimistic lock]; Link and Unlink appear where the tab offered
  them. **(e)** "Search users" waits 500 ms after typing before it asks
  [one request per term, as the tab did]. **(f)** Daily spend is the
  table of UTC days the tab showed (`DailySpend`), not a chart [the spec
  asks for daily spend for the range; a table needs no lazy-loaded chart]. *Superseded 2026-11-26 (LP3, user: "Daily spend should be a timeline chart"): the `SpendTimelinePanel` chart, with the table as its Table view.*

  | Test | Proves |
  |---|---|
  | T-LP6 | "Search users" has the magnifier; one character shows "Type at least 2 characters"; a longer term narrows the list, and "No users found" when nothing matches |
  | T-LP7 | The detail read returns `teams[]` and `appUser` to the three global roles and neither to a lead; the route's role table and LD23 are unchanged |
  | T-LP8 | The page: identity, spend, budget, daily spend, teams, the linked person and their team, or "Not linked to a dashboard user"; an unknown id and a lead get the missing page |
  | T-LP9 | The user cell links to the page; nothing renders under the table; Reset spend and Link / Unlink work from the page for the roles that have them |
  | T-LP10 | The user page and the Team page summary link to the LiteLLM pages only for the three global roles |

  **Name and spend over time (unit LP3, 2026-11-26; user).**
  - The breadcrumb's last item is the user's **alias** (LiteLLM's
    `user_alias`), else the **email**, else the id; resolved on the server
    by `proxyUserExists` (its one `getUser` call), with the no-call and
    failure cases and the truncation of the LiteLLM team page. Superseded:
    the id as the breadcrumb's last item.
  - "Daily spend" becomes **Spend over time**: the shared
    `SpendTimelinePanel`, from the page's one read. The table that stood
    here is its Table view (superseded 2026-11-26: the table as the only
    view). Absent under the cap, as before.
  - *LP3 agent decision (2026-11-26, coordinator ruling):* `PageHeader`'s
    last breadcrumb item truncates on one line (Tailwind `truncate`, capped
    at the 72ch measure and the available width; Design System — *Layout*;
    Rule 40.6) and carries `title` with the full
    value; the change is optional and backwards compatible, so no other
    caller changes visibly [the spec asks for truncation with the full
    value in `title`, and only the breadcrumb element itself can carry it;
    a wrapper around the header would put the tooltip on the whole header].

  | Test | Proves |
  |---|---|
  | T-LP13 | The breadcrumb: the alias, else the email, else the id; the id where the check makes no call or the call fails; one call as before; an unknown id is still the missing page; truncated with `title` |
  | T-LP17 | E2E: both pages for the three reading roles: the breadcrumb name, the chart, Weekly by click; axe at 375px and desktop |

- **LiteLLM Organisation spend chart (unit OC1, user, 2026-11-26: "i
  prefer to display as a chart, timeline for example"; D-OC-1 to
  D-OC-11).** The Organisation tab opens with four tiles — Total spend,
  Requests, Tokens, Average cost per request ("—" with no requests) — then
  the panel **Spend over time**, then the LiteLLM teams table. All figures
  are LiteLLM-reported, for the range in the top bar, by UTC day (LD20).
  - **The chart** is a `SpendTimelineChart`: one bar per UTC day; the axis
    covers every day of the range, and a day LiteLLM reports nothing for
    has no bar. *(Partly superseded 2026-11-26, unit OC2: with Bucket size Weekly, one bar per UTC week — see* Compared with LiteLLM's own Usage page *below.)*
  - **Three switches**, kept in the URL (`metric`, `by`, `view`; a default
    is not written): *(partly superseded 2026-11-26, unit OC2: a fourth switch, Bucket size, `bucket` in the URL — see below)*
    - *Metric*: ~~Spend (default), Requests, Tokens~~ *(superseded 2026-11-26, unit OC2: LiteLLM's order)* Spend (default), Tokens, Requests.
    - *Breakdown*: ~~Total (default), By team~~ *(superseded 2026-11-26, unit OC3: Total (default), By team, By model — see* By model *below)*. By team stacks the LiteLLM
      teams: the seven largest of the range by the chosen metric, then
      "Other teams"; a legend names them.
    - *View*: Chart (default), Table. The table shows the same numbers:
      per day, the chosen metric for each series and the total.
  - An option the answer carries no data for is disabled and says "Not
    reported by LiteLLM".
  - The daily table that stood here ("Daily spend by UTC day") is now the
    Table view (superseded 2026-11-26: the table as the only view). The
    other pages that show that table are unchanged.
  - Below `md` the switches wrap, targets are 44px, and the page does not
    scroll sideways.
  - Not shown: ~~a breakdown by model,~~ *(superseded 2026-11-26, unit OC3: shown by model name, see* By model *below)* provider or key; an export.

  | Test | Proves |
  |---|---|
  | T-OC1 | `GET /api/litellm/org`: per-day `requests` and `tokens`; range totals; for every day the sum of `dailyByTeam` equals `daily` (within 1e-6) and each team's days sum to its `spend`; no LiteLLM call is added; the role table is unchanged (`401`; `403` for a lead and a member, before parsing); not configured → empty lists and no call |
  | T-OC2 | The answer schema: an answer with the new fields and one without both parse; a negative or non-numeric figure does not |
  | T-OC3 | The chart: one slot per UTC day of the range, a bar only for reported days; several series stack; colours come from tokens; the `role="img"` label; the empty state; no animation under reduced motion |
  | T-OC4 | The panel: defaults Spend, Total, Chart; each switch changes the view and the URL, and a URL with the three values restores it; By team shows seven teams and "Other teams" for nine; the Table view shows the same numbers; an option without data is disabled with its reason |
  | T-OC5 | The tiles: the four figures; "—" for the average with no requests |
  | T-OC6 | The tab: no daily table by default; tiles, panel and the teams table in that order; "LiteLLM not configured", "No teams" and "LiteLLM unavailable" unchanged |
  | T-OC7 | E2E for `internal-admin`, `internal-org-admin` and `internal-auditor`: the chart is shown; By team and Table by click; axe clean at 375px and desktop in both views; no horizontal page scroll at 375px |

  *How OC1 builds it (agent decisions, 2026-11-26, unit OC1).*
  - **The switches are segmented toggle groups, not radio groups.** Each switch is a `role="group"` named by its visible label, and each option a button with `aria-pressed`; Tab moves between the options and Enter or Space selects. Reason: a single-choice control of three or fewer options reads well as toggle buttons, and the ARIA radio pattern would also need one tab stop and arrow keys; the project has no radio-group primitive.
  - **The By team URL value is `by=team`.** Reason: the spec names the option "By team" but not its value; `metric`, `by`, `view` stay short.
  - ~~**A team whose range read fails is left out of `dailyByTeam`** and, as today, out of `daily` and the totals (the route tolerates a failed read, LD34); the sums therefore stay equal (T-OC1).~~ *(superseded 2026-11-26, OC1 review Q-B1: the route does not tolerate a failed range read.)* **A failed range read fails the request** (App Teams AT7, LD34), so `dailyByTeam` always holds every proxy team and its sums equal `daily` (T-OC1).
  - **The new counts stay strict.** `requests`, `tokens` and `failedRequests` are `.nonnegative()` in the schema: a negative count from LiteLLM is contract drift and fails the answer visibly, as for the other LiteLLM views (coordinator ruling, 2026-11-26, OC1 review Q-W1; FX1).
  - **The Table view lists only the days that have a value;** the chart keeps every day of the range on its axis (D-OC-6).

  **Compared with LiteLLM's own Usage page (unit OC2, 2026-11-26; LiteLLM
  1.109.1, read in the browser by the planner; D-F-1 to D-F-8).**
  - *Metric* is in LiteLLM's order: Spend, Tokens, Requests (superseded:
    Spend, Requests, Tokens).
  - A fourth switch, *Bucket size*: Daily (default), Weekly (`bucket` in
    the URL). A week is Monday to Sunday in UTC and is labelled by its
    first day; a first or last bar that covers fewer than seven days is
    marked "part week" in the tooltip and the table view.
  - The panel has a one-line subtitle that says what is drawn, for example
    "Daily spend by team, 7 largest stacked".
  - The Requests tile shows "n ok · n failed" under the figure when
    LiteLLM reports the split. The split shows when the totals carry `successfulRequests` and `failedRequests`; a field LiteLLM leaves out of a day counts as 0, as LiteLLM reports it (its spend metrics default each count to 0; coordinator ruling, 2026-11-26, OC2 review).
  - The LiteLLM teams table gains **Share** (the team's part of the total
    spend, a percentage with a thin bar; "—" with no spend), **Requests**
    and **Tokens**; Requests and Tokens are hidden below `lg`.
  - Not copied, with the reason: a log scale (stacked bars on a log axis
    misstate the parts, and a day without spend cannot be drawn); panels
    by provider, key, agent, endpoint and user, and an export (keys and
    per-user figures have their own pages and visibility rules); ~~a
    breakdown by model (the shared normaliser does not know LiteLLM's
    model names yet; open)~~ *(superseded 2026-11-26, unit OC3: by model
    name, see* By model *below)*.

  | Test | Proves |
  |---|---|
  | T-OC8 | `GET /api/litellm/org`: `totals.successfulRequests`, and per team `requests` and `tokens` that equal the sums of that team's days; no LiteLLM call added; the role table unchanged |
  | T-OC9 | Weekly: bars are Monday-to-Sunday UTC weeks whose values are the sums of their days; a part week is marked; the total equals the daily total; `bucket` in the URL restores it |
  | T-OC10 | The metric order; the subtitle for each metric, breakdown and bucket |
  | T-OC11 | The Requests tile's "n ok · n failed"; absent without the split |
  | T-OC12 | The teams table: Share sums to 100 % within rounding and is "—" with no spend; Requests and Tokens per team; hidden below `lg`; the cards at 375px |
  | T-OC13 | E2E: Weekly by click for the three reading roles; axe at 375px and desktop |

  *How OC2 builds it (agent decisions, 2026-11-26, unit OC2).*
  - **Weeks are computed with plain UTC date arithmetic** (`weeklyBuckets` in `components/litellm/organisation/format.ts`: each day parsed as `YYYY-MM-DDT00:00:00Z`, the week's Monday from `getUTCDay`), not with `date-fns`. Reason: it never touches the local time zone (Rule 20.1) and needs no extra import; the tests run it under two non-UTC zones.
  - **The week label uses the `en-GB` short month** ("Week of 16 Nov"); the runtime's ICU writes September as "Sept".
  - **The subtitle is its own line** under the panel's description "LiteLLM-reported, per UTC day.", which stays (the LiteLLM-reported label, LT8).

  **By model (unit OC3, 2026-11-26; user: "Yes, plan it", "By model
  name"; D-M-1 to D-M-13).**
  - *Breakdown* gains **By model** (`by=model`). It stacks LiteLLM's model
    names: the eight largest of the range by spend, then "Other models
    (n)", in the model-name palette (*Chart Colors (Per LiteLLM model
    name)*). The eight and their order are the same for every metric and
    bucket size.
  - Usage LiteLLM did not break down by model is its own series, "Not
    broken down", drawn hatched in `--color-muted-foreground`.
  - It works with *Metric*, *Bucket size* and *View*; the subtitle reads
    "Daily spend by model, 8 largest stacked" (and so on for the other
    choices). A legend names every series; a long name is truncated with
    the full name in `title`. With no breakdown in the range the option is
    disabled: "Not reported by LiteLLM".
  - A **Models** panel under the chart lists the model names: Model
    (monospace, truncated, the full name in `title`; the series colour
    mark when the chart draws it), Spend, Share, Requests, Tokens; the ten
    largest by spend, the rest as one row "n more models"; cards below
    `md`. Without a breakdown it shows "Not reported by LiteLLM".
  - Superseded: "Not shown: a breakdown by model" (OC1) and "a breakdown by
    model (… open)" (OC2). Still not shown: by provider, key or public
    model name; by model per team; a model family for a LiteLLM name.

  | Test | Proves |
  |---|---|
  | T-OC16 | *By model* stacks the eight largest names by range spend, "Other models (n)" and the hatched "Not broken down"; the order and each model's colour stay the same for every metric and bucket size; `by=model` in the URL restores it; the subtitle; the legend and the table view name each series; disabled with "Not reported by LiteLLM" when no day has a breakdown |
  | T-OC17 | The Models table: the rows in spend order by default (sortable from 2026-12-01, unit OS1), the colour mark only on the names the chart draws, Share, the "n more models" row, "(no model name)", the empty sentence, a long name truncated with its `title`, the cards at 375px |
  | T-OC19 | E2E: *By model* by click for the three reading roles; the Models table; axe at 375px and desktop |

  *How OC3 builds it (agent decisions, 2026-11-30, unit OC3).*
  - **`otherModels` is present only when there are more than thirty names**; with thirty or fewer, and in the not-configured answer, it is absent (the schema keeps it optional). Reason: an empty object would carry no figure.
  - **The legend gains two optional props** (`ChartLegend`: `pattern` for the hatched swatch and `title` for a truncated name's full text), so the legend shows "Not broken down" hatched as the chart draws it.
  - **One Share cell for both tables**: `ShareValue` (`components/litellm/organisation/ShareValue.tsx`) is used by the LiteLLM teams table and the Models table, so the one-decimal and thin-bar format cannot drift between them.
  - **Sorting the Organisation tables (unit OS1; user, 2026-12-01: "In
    litellm organization, users should able to sort table data for any
    column").** Every column header of the three tables of LiteLLM →
    Organisation sorts: *LiteLLM teams* (Alias, Spend, Share, Requests,
    Tokens, Budget, Members, App team), *Models* (Model, Spend, Share,
    Requests, Tokens) and the spend panel's *Table* view (the date or week,
    each series column, Total). Agent decisions, 2026-12-01:
    - **OS-D1 — In the browser, on the rows the route already sent.** No
      route change and no LiteLLM call [the answer already holds every row
      these tables show].
    - **OS-D2 — The header is the one `SortableHeader`** (amended by OS-D6) (a button in the
      `th`, `aria-sort`, an arrow that is not the only signal). It gains
      optional URL key names; its default stays `sort` and `dir`, so every
      other table is unchanged. The three tables keep separate state in the
      URL: `teamsSort` / `teamsDir`, `modelsSort` / `modelsDir`, `tableSort`
      / `tableDir` (Rule 40.5). A first click sorts ascending, a second
      descending, as on every other table. An absent or unknown key gives
      the default order: the teams as the route sends them, the models by
      spend descending, the dates ascending. For the *Table* view the key of
      a series column is the series key; a key that is not among the
      current series is unknown.
    - **OS-D3 — Order rules** [the same rules as the other tables, so a column never reorders differently between pages; a missing value last keeps real rows on top]. Text compares without case and with numbers
      in natural order; numbers compare as numbers; Share sorts by its
      value. A missing value ("—", "unlinked") is last in both directions.
      "No limit" is a value larger than any budget. Ties fall back to the
      name, then the id; the sort is stable.
    - **OS-D4 — Pinned row and colours** [the colour follows the chart's spend rank, and a summary row is not data to sort]. The "n more models" row stays
      last in every order: the sort orders only the ten listed model names,
      and the summary row is appended after it. A model's colour mark stays with the model: it
      comes from the spend rank the chart uses, never from the row's place.
    - **OS-D5 — Narrow screens.** Below `md` the card lists follow the same
      order and get no sort control; between `md` and `lg` the Requests and
      Tokens columns are hidden, so their headers are too [the request is
      about the tables; a sort control for the cards is not built].
    - **OS-D6 — Defaults and keys, as built (agent decisions, 2026-12-01,
      unit OS1).** With no parameter no header is marked sorted: the models'
      default spend order is the order the route sends, so a first click on
      Spend sorts ascending like every other first click. In the *Total*
      breakdown the one series column takes the key `series-total`, so
      `tableSort=total` marks only the Total column [two headers must never
      share one key]. A tie falls back to the name, then the id, ascending in
      both directions [a tie is not ordered by the column, so reversing it
      would move rows for no reason].

    | Test | Proves |
    |---|---|
    | T-OS1 | The sort function, one row per class: text without case, numbers, a missing value last in both directions, "No limit" above every amount, a tie by name then id, an unknown key gives the input order |
    | T-OS2 | *LiteLLM teams*: each of the eight headers sorts both ways with `aria-sort`; the state is `teamsSort` / `teamsDir`; with no parameters the order is the route's |
    | T-OS3 | *Models*: each of the five headers sorts; "n more models" is last in every order; the colour marks do not move with the sort |
    | T-OS4 | The *Table* view: the date column, a series column and Total sort; a weekly bucket sorts by its first day; a series key that is no longer shown gives the default order |
    | T-OS5 | `SortableHeader` with its own URL key names leaves `sort` and `dir` alone, and two tables on one page sort independently; with no names it behaves as before |
    | T-OS6 | Below `md` the two card lists follow the URL's order |
    | T-OS7 | E2E: a click on a header reorders the table and a reload keeps the order; axe at desktop |
  - **The reducer reads three metrics** of each model entry (`spend`, `api_requests`, `total_tokens`) besides the model name and the day; nothing else of `breakdown` (LT38; the rule itself is LiteLLM spec — *Reads*, "The model breakdown", which T-OC14 cites).

- **Users, round 3 (unit UP1, user, 2026-11-25; D-R3-10 to D-R3-13).**
  - "Create and link" is renamed **"Create LiteLLM user"** (superseded:
    the label "Create and link", LW1 and D16; the gate of LW1 is unchanged).
  - The "Match found" badge is removed (superseded: the badge of D16,
    2026-11-17). A match shows the LiteLLM email and **Link**.
  - In the People table the name is a visible link, and a click on a row
    opens the person's page; a click on a control in the row does not.
  - The user page's LiteLLM block shows what the list shows for that
    person: linked, a match (the email and **Link**), or "No LiteLLM user
    with that email". The match is returned by `GET /api/identities/[oid]`
    only to a caller who may link (`internal-admin`, `internal-org-admin`);
    an auditor sees "Not linked". No LiteLLM user is created on the page
    (D-US9).
  - For a linked person the page has a **LiteLLM usage** block: spend and
    budget, from `GET /api/litellm/users/[litellmUserId]` with the URL date
    range; omitted under LD23. The person's LiteLLM teams are on the
    LiteLLM user page (unit LP2), which this block links to for the three
    global roles.
  - The profile's edit control is a labelled button, "Edit name".
  - `FieldHelp` texts:

    | Field | Text |
    |---|---|
    | Create LiteLLM user | Creates a user in LiteLLM with this person's email and links it to this person. It sets no team, key or budget. |
    | Link to an existing LiteLLM user | Connects this person to a LiteLLM user that already exists, so their LiteLLM spend shows here. Nothing changes in LiteLLM. |
    | Link (a match) | A LiteLLM user has the same email. Link connects the two after you confirm. |
    | LiteLLM (column) | Whether this person is connected to a LiteLLM user. Their LiteLLM spend and budget show only when they are. |
    | Sign-in | How this person signs in: Microsoft (SSO), a password managed here, or the local developer sign-in. |
    | Sync from LiteLLM | Reads the users LiteLLM has and links or lists them here. It writes nothing to LiteLLM. |
    | Usage identities | The names this person's Bedrock usage appears under in AWS. Their cost is counted for them. |
    | Aliases | Other email addresses that belong to this person. |
    | Global roles | Roles that apply to the whole organisation, granted here by an admin. |

  | Test | Proves |
  |---|---|
  | T-UP1 | The action reads "Create LiteLLM user" on the people rows and in its dialog; its help text; absent when `createUser` is unavailable |
  | T-UP2 | No "Match found" badge; a match shows the email and Link; the confirm dialog is unchanged |
  | T-UP3 | `FieldHelp`: the button's name, opens on click and Enter, closes on Escape, focus returns, axe clean |
  | T-UP4 | The name is a visible link; a row click opens the user page, a click on a row button does not |
  | T-UP5 | The user page's LiteLLM state equals the list's for the same person; the read returns the match only to a caller who may link; an auditor sees "Not linked"; no create action on the page |
  | T-UP6 | The LiteLLM usage block for a linked person: spend and budget for the URL range; omitted under LD23; "LiteLLM unavailable" on an outage |
  | T-UP7 | The profile edit is the labelled button "Edit name", only where the caller may edit |

- **Team page, round 3 (unit TP1, user, 2026-11-25: "I dont understand what
  each field means"; "team detailed info, and add an edit button";
  D-R3-10, D-R3-14; Q-R3-2, user, 2026-11-25: `internal-admin` and `internal-org-admin` may rename a created team and move it to another department, both fields; leads may not).**
  - **Summary.** The page opens with a panel: the team name, department,
    kind ("From an AWS account" or "Created here"), lead names, member
    count, the LiteLLM team, and the budget resets in the range. A lead
    sees "Linked" or "Not linked" and never the LiteLLM team id (ruling
    Q-B1). Built on the server per request; no new read route.
  - **Edit team** (superseded 2026-11-27 by *Team page, round 4*, unit
    TM2: the dialog is the Details panel of the Edit page). For
    `internal-admin` and `internal-org-admin`, on a
    created team: a dialog with the name (1–80 characters, trimmed) and the
    department (the picker of New team). `PATCH /api/teams/[id]` (Access
    Control — *Edit a created team*). A team that comes from an AWS account
    has no Edit team; the summary says "Edited in Settings → AWS accounts".
  - `FieldHelp` texts:

    | Field | Text |
    |---|---|
    | Members | The people in this team. A person is in one team at most. |
    | Work email or UPN (new member) | The address the person signs in with. If they have not signed in yet, they get an invitation that binds when they do. |
    | Team admins (superseded 2026-12-01 by unit TL1: renamed Team leads) | People who lead this team: they manage its members and what it shows. |
    | Team totals | Whether members see this team's total cost and its breakdowns. |
    | User level | Which per-person rows members see: everyone's (All), only their own (Own), or none. |
    | Department totals | Whether members of this department's teams see the department's total. It reveals the other teams' combined spend. |
    | User level cap | The most any team in this department may show per person. A team set higher is limited to this. |
    | Pending invitations | People invited by email who have not signed in yet. (A field-help term only; the separate section is superseded 2026-11-27 by *Team page, round 4*, unit TM2.) |
    | Stale access | Access held by someone who has not signed in for a long time. Review it and remove what is not needed. |
    | Max budget | The most this LiteLLM team may spend in one budget period. LiteLLM refuses requests above it. |
    | Budget period | How often LiteLLM sets the spend counter back to zero. |
    | TPM limit / RPM limit | The most tokens, or requests, per minute LiteLLM accepts for this team. |
    | Models | The models this LiteLLM team may call. |

  | Test | Proves |
  |---|---|
  | T-TP1 | The summary shows name, department, kind, lead names, member count and the LiteLLM team; a lead sees "Linked" or "Not linked", never the id |
  | T-TP2 | `PATCH /api/teams/[id]`: role table (admin, org-admin `200`; lead, auditor, member `403` before parsing; unauthenticated `401`); one `denied` record per refusal |
  | T-TP3 | A stale version is `409`; a taken name is the creation error; a registry team is `400`; an unknown or out-of-scope team is the same `404` |
  | T-TP4 | The write records `appteam.update` with the old and new values; the team directory cache is refreshed, so the list, the pickers and the users table show the new name |
  | T-TP5 | After a move, a lead of the old department no longer has the team in scope and a lead of the new one has |
  | T-TP6 | `FieldHelp` on each field of the table above, with that text |
  | T-TP7 | (dialog superseded 2026-11-27 by *Team page, round 4*, unit TM2: the Details panel of the Edit page) Edit team is absent for a lead, an auditor and on a registry team; E2E click for admin and org-admin; axe with the dialog open at 375px and desktop |

  *Agent decisions (2026-11-25, unit TP1; Rule 00.3):*
  - **D-TP1a — the LiteLLM read on the summary.** For the three global roles the summary reads the team's alias from `listProxyTeams`; if LiteLLM fails, the summary shows the linked id without the alias instead of failing the page (the page's other panels already degrade the same way). A lead's summary makes no LiteLLM read beyond the link record. Reason: one slow or failing source must not break the page (Rule 40.4). The linked state comes from the app's team link record, so it shows even when LiteLLM is not configured; the alias needs LiteLLM.
  - **D-TP1b — Budget period.** The LiteLLM budget panel had no *Budget period* field, so the help for it sits on a read-only "Budget period" row of that panel. Reason: the spec table lists the field; a help button needs a label to stand beside.
  - **D-TP1c — budget resets in the range** count the existing BudgetReset ledger rows of the team in the URL range (`listTeamResets`); no new data function. Reason: the summary is built from reads that exist.
  - **D-TP1e — the summary loads in its own section.** The summary is an async section inside its own `Suspense` and `ErrorBoundary`; the page does not await it, so a failing read shows the section's error state and the rest of the page renders (Rule 40.4, 60.12; TP1 review r1).
  - **D-TP1f — help names and placement.** Each help button is named after the visible label beside it (WCAG *Label in Name*): *Tokens per minute* and *Requests per minute* each get their own button with the TPM / RPM text; the *Models* help sits beside the visible *Models* title. The summary labels the lead names **Team admins**, the name of the page's section for them.
  - **D-TP1d — registry team detection.** `PATCH /api/teams/[id]` treats an id as a registry team when it is not an app-team id and the account registry has it; such a team is `400` "Edited in Settings → AWS accounts"; any other unknown id is `404`. Reason: the registry is the source of a registry team's name and department (Access Control — *Edit a created team*).

- **Reset spend from the LiteLLM users tab and the Users page (unit RS1, user request 2026-11-18: "Can you add the button in the litellm user as well and user 'page'?"; coordinator decisions D1–D5, 2026-11-18).** A row action **Reset spend** on Management → LiteLLM → *LiteLLM users* and on Management → Users (linked users only). LiteLLM resets spend **per team membership** (`resetMemberSpend`), so there is no per-person reset and no new allowlisted operation (D1) (superseded 2026-11-19, RS2: `resetUserSpend` is the user-level reset, *Reset any LiteLLM user* below). The action opens a dialog listing the person's LiteLLM team memberships with each one's spend and budget ("No budget" when unlimited — reset is allowed, D5) and its own confirm; **Reset all listed** runs the per-team resets one at a time and reports each team's result (D2). Each reset uses the existing `POST /api/litellm/teams/[teamId]/members/[oid]/reset-spend` with its matrix (Lead in scope, `internal-org-admin`, `internal-admin`), audit and BudgetReset ledger (trigger `direct`); the dialog lists only the teams the caller may reset — a Lead sees only its own (D3). The action is shown only when `resetMemberSpend` is enabled, the row has an app identity (`oid`) and the caller may write members; otherwise it is absent, as on the Team page (D4) (superseded 2026-11-19, RS2, for the *LiteLLM users* tab: every row has the action and the dialog runs by LiteLLM ids; the app-identity condition stays for the Users page, which lists app users). A budget of `0` shows as `$0.00`, not "No budget" — it blocks all spend in LiteLLM (coordinator ruling R1, 2026-11-18). The memberships come from the team directory (`buildTeamDirectory`: registry teams and created app teams, M2), so a created app team linked to one of the person's LiteLLM teams is listed (RS1 review, 2026-11-18). `getTeam` runs once per listed team, at most 5 at a time (`runBoundedSettled`), bounded by the person's linked teams (agent decision, RS1). Any new read for the memberships is a scoped GET that follows LD37 and registers in the route registry. Members are matched to the person by `user_id` or email **and** by the identity link (`litellmUserId`, D7). *Agent decisions (2026-11-18, RS1):* the dialog reads `GET /api/litellm/users/[litellmUserId]/memberships` (LiteLLM spec — *API routes*) and takes the `oid` from the row, since the reset route resolves the LiteLLM user from it; on the *LiteLLM users* tab the action follows the list's `mayLink` and `enabledOperations` (only global readers see that list); on the Users page the server sets `canResetSpend` (LiteLLM configured, `resetMemberSpend` enabled, the caller may link).
- **Reset any LiteLLM user (unit RS2, user, 2026-11-19: Q16–Q19; LiteLLM LD39; the three places, D-RS7).** Reset no longer needs an app identity: the dialog and the buttons call the LiteLLM-id routes (`POST /api/litellm/users/[litellmUserId]/reset-spend`, `POST /api/litellm/proxy-teams/[litellmTeamId]/members/[litellmUserId]/reset-spend` and `/reset-budget`). A control whose operation is off is absent, never dead. *Agent decisions (2026-11-23, RS2 build):* in the reset dialog of a row with no app identity, the team memberships are listed but carry no per-team reset and no **Reset all listed** — the memberships read gives dashboard team ids only, and the per-member reset of an unlinked person is on Management → LiteLLM → *LiteLLM teams* (the members panel); the user-level reset stays available. On Management → Team, the user-level option is a radio beside the default **This team only** in the member's reset dialog; an unlinked member's buttons are labelled by email; when the members response has no `litellmTeamId` the unlinked row shows no reset buttons.
  - **Management → LiteLLM → LiteLLM users:** **every row** has **Reset spend** (before RS2: linked rows only). The dialog lists **"User spend (all of LiteLLM)"** first, for Admin and org-admin, then the user's team memberships as RS1 listed them.
  - **Management → LiteLLM → LiteLLM teams:** a team row opens its **members** (`GET /api/litellm/proxy-teams/[litellmTeamId]/members`: email, spend, budget, the linked app person or none; at most 200). Each member has **Reset spend** and **Reset budget** for Admin and org-admin; the auditor sees the list and no button.
  - **Management → Team (the Lead's page):** a LiteLLM member with no app membership keeps RS1's note and now also has the two actions (Reset spend, Reset budget). Every member row's reset dialog also offers **"User spend (all of LiteLLM)"**: a Lead does not see the LiteLLM users tab, so this is where a Lead uses the user-level reset (the server allows it only for a member of a team in the Lead's scope, otherwise `404`).
  - **Toggle rule (coordinator decision R1, 2026-11-24, RS2 review round 2; reason: "absent, never dead" per control, and RS1's users-tab button must not disappear when only `resetMemberSpend` is on).** Each reset control appears exactly when its own operation is on, and the dialog opens when either is on. The users-tab button shows when `resetMemberSpend` or `resetUserSpend` is on (restores RS1); inside the dialog the per-team Reset and **Reset all listed** need `resetMemberSpend`, and **User spend (all of LiteLLM)** needs `resetUserSpend`. The Team-page member row offers the user-level option when `resetUserSpend` is on, even if `resetMemberSpend` is off.
  - **Dialog text (D-RS9):** a reset clears the spend counter LiteLLM checks against the budget; usage history, the dashboard's own cost data and the audit log do not change. The "User spend (all of LiteLLM)" option also says it clears the person's spend across **all of their teams**, not only this one. Confirm in an `AlertDialog` naming the person and the effect, Cancel focused first, as for other destructive actions.
- **Link refused for an administrator (Access Control LK-D1, 2026-12-09).** `LiteLLMLinkCell` shows, for `PRIVILEGED_TARGET`, "That LiteLLM user is an administrator account. It links only to the person with the same email." *(A text for unit FU1's manual admin link, D39, was dropped before landing: the user kept LK-D1, 2026-12-13.)*
- **User link states (D16, user, 2026-11-17; unit M3).** Each app user row shows **Linked**, **Match found** *(the state's name only: the badge is not shown from 2026-11-25, UP1, D-R3-12; a match shows the LiteLLM email and **Link**)* (a LiteLLM user whose email equals the app user's verified canonical email: a suggestion, linked only after "Link" in an `AlertDialog` that names both sides — ~~never automatic, Access Control D27~~ *amended 2026-11-18, unit SYNC1 (user): the LiteLLM user sync and the sign-in link link an exact Entra id or email match without a click, Access Control — LiteLLM user sync; this suggestion and its click stay for the manual link*) or **No LiteLLM user with that email**, with two actions: *Link to an existing LiteLLM user* (search, pick, and a required written reason, because the emails differ) and, on OSS only, *Create and link* *(renamed "Create LiteLLM user" 2026-11-25, UP1)* *(amended 2026-11-18, user, unit LW1: and only when SSO is not enabled; absent with SSO, see* Create and link follows the gate*)*. On Enterprise *Create and link* is absent and the row says "Sign in to LiteLLM once, then retry." Link and unlink controls render only for admin and org-admin and never on the caller's own row; the auditor reads.
- **Team lead sign-in (D14, agent decision, 2026-11-17; item 1; unit M3; was "dev sign-in as a lead", renamed at the user's direction, 2026-11-18).** The dev sign-in form's role select gains **Team lead**, which signs in as the seeded team lead identity through the existing stored-identity path (Access Control — *Dev login*). Shown only where the dev login is (outside production, Entra not configured). (agent decision, 2026-11-18, unit M3: the Team lead choice posts the fixed seeded oid `local:team-lead@localhost` as the `identity` and no role; the dev resolver matches that exact oid before the email path, because the oid contains `@` but is not a valid email address; the typed identity field is disabled while Team lead is chosen.)

## Responsive Tables

Data tables (`UsageTable`, `RankingList`) have up to 8 columns, which cannot fit a 375px viewport without horizontal scroll — an anti-pattern. Tables therefore adapt by breakpoint:

- **Desktop / tablet (≥ `md`, 768px+):** Full table — all columns, sortable headers.
- **Mobile (< `md`):** Each row collapses into a **card**. The entity name is the card title, Cost is shown prominently, and the remaining metrics render as label–value pairs. TanStack Table drives both renders from the same data, sorting, and pagination.

Sort and filter controls (`SearchInput`, `ModelFilter`, `Pagination`) remain available in both layouts; `ColumnToggle` is hidden in card-list mode. No horizontal scroll at any viewport. *(Superseded 2026-12-03 by *Layout defects on small and medium screens* — RV-D7, for a table too wide for its panel at `md` and up: it scrolls inside its own wrapper, with the entity column first; the page never scrolls sideways. Reason: the user, 2026-12-03, reports member rows breaking into several lines, and hiding columns to fit is not allowed.)*

Table spec (agent decision, 2026-11-16): sticky header; numeric columns right-aligned in JetBrains Mono with tabular figures, header aligned with its column; inline row actions as 32px icon buttons with tooltips naming the action, destructive last and separated; Columns toggle on every desktop table (hidden in card-list mode); pagination controls only when there is more than one page, with the row count always shown; the card list uses the non-hideable column as the card title. Touch targets reach 44px below `md` and on coarse pointers.

## Date Filtering

Global date filter rendered once in the top bar, shared by every dashboard page:

- **Presets:** 7 days, 30 days, 90 days, Custom range
- **Default:** Last 30 days
- **Control:** a segmented toggle (`7D / 30D / 90D / Custom`) on one bordered
  track; the active preset is filled with the brand primary, inactive segments
  are muted text (see **Control Patterns**). `Custom` opens a shadcn/ui
  `Calendar` in a `Popover`.
- **Date logic:** UTC calendar-day arithmetic (Rule 20.1); custom ranges clamp
  to a 90-day span (Rule 20.8). date-fns is used for display formatting only.
- **Persistence:** nuqs stores `dateFrom`/`dateTo` in URL search params
  (shareable, bookmarkable). The control sits under a `<Suspense>` boundary so
  pages still prerender statically.
- **Scope:** Applies to all charts and tables on the current page.

## Control Patterns

Conventions for interactive controls, established with the global
`DateRangePicker` and applied to every later phase. All use semantic tokens —
**no raw hex** (Rule 40.2).

- **Segmented toggles** (preset pickers, tab-like switches): a single bordered
  track (`border-border bg-card`) holding the options. The active option is
  filled `bg-primary text-primary-foreground`; inactive options are
  `text-muted-foreground` with a `hover:text-foreground` lift. Expose state with
  `aria-pressed`.
- **Icon / navigation buttons** (calendar arrows, close, chevrons): the `ghost`
  button variant — no bordered box. Muted by default, foreground on hover.
  Reserve `outline` (bordered) buttons for standalone secondary actions, not for
  inline icon affordances.
- **Popovers, dropdowns, and dialogs:** floating surfaces — `--radius-card` (8px), a light `border-border/60` and `--shadow-overlay` on `bg-popover`; the only shadowed surfaces in the app (agent decision, 2026-11-16).
- **Buttons:** one filled primary per view; section and toolbar actions `outline` or `ghost` at 32px; `secondary` is a neutral fill; destructive confirmations use the `destructive` variant with Cancel focused first (agent decision, 2026-11-16).
- **Tabs:** 36px strip with a full-width bottom border; active tab foreground text with a 2px primary indicator; horizontal scroll on narrow screens, never wrap; state in the URL (agent decision, 2026-11-16).
- **Switches:** shadcn `Switch` (`role=switch`), `--color-input` track border when off, `bg-primary` when on (agent decision, 2026-11-16: replaces two hand-rolled switches).
- **Key–value lists:** `<dl>`, label column 8–12rem muted 13px, value 13px (mono for IDs and numbers), 32px rows (agent decision, 2026-11-16).
- **Selection & ranges:** the selected item is `bg-primary`; a range band uses
  `primary-subtle` (amended 2026-11-16: `accent` is now neutral); "today"/current markers are a subtle `accent/60` chip, never a
  competing fill.
- **Focus:** keep a visible focus indicator on every interactive element (Rule 60.30) at 2-4px and at least 3:1 against the adjacent background (WCAG 1.4.11); from the compact refresh every primitive uses `focus-visible:ring-2 ring-focus-ring ring-offset-2` (agent decision, 2026-11-16: brought forward from Phase 5). Its colour is the dedicated opaque `--color-focus-ring` token,
  not the translucent `--color-ring` / `ring-ring/50` (about 1.3:1 on white). A
  box-shadow ring is hidden in forced-colors mode, so pair it with
  `outline-hidden` (Tailwind v4: a transparent outline that forced colors
  repaint), never `outline-none`. On `bg-primary` controls the ring sits outside the element (ring offset or outer edge against the surface), since `--color-focus-ring` equals `--color-primary`. Never remove it to tidy a layout (decided
  2026-11-06; applied in the Phase 5 accessibility audit).

## Component Inventory

### Layout & Navigation

| Component | Source | Purpose |
|-----------|--------|---------|
| `Sidebar` | shadcn/ui | Collapsible navigation with active state. Locally patched (2026-10-29): `components/ui/sidebar.tsx` renders desktop markup until hydrated, uses the `border-sidebar-border` token for its edge, and `hooks/use-mobile.ts` uses `useSyncExternalStore`, so a late-hydrating `<Suspense>` does not mismatch at mobile widths; the mobile sheet returns focus to the `SidebarTrigger` on close (`onCloseAutoFocus`), and `SidebarMenuButton` tooltips are held closed on mobile so a single Escape closes the sheet — re-apply after any `shadcn add sidebar`. Nav and brand links close the mobile sheet on click (`AppSidebar`); the footer toggle's accessible name, icon and tooltip follow its action ("Collapse" / "Expand"; always "Collapse" in the mobile sheet) (`AppSidebar`, 2026-10-30). Width `14rem`, menu buttons 32px, groups Usage / Management / Administration (Management replaces Gateway, decided 2026-11-16, user), footer collapse icon button (amended 2026-11-16). |
| `CommandMenu` | shadcn/ui (cmdk) | Cmd+K quick search — jump to any department, team, user, service (*CommandMenu with real data*, unit P5C) |
| `Kbd` | Custom | Keyboard shortcut hints |
| `PageHeader` | Custom | Breadcrumb, entity title (`h2`), description, actions, tabs and toolbar slot at the top of every dashboard page (agent decision, 2026-11-16) |
| `PageTabs` | shadcn/ui Tabs | URL-bound tabs on the one `Tabs` component: view tabs (Ranking, Team page) and route tabs (Settings and its second rows) (agent decision, 2026-11-16; amended 2026-11-16, user: the LiteLLM tab row became Management routes) |
| `Breadcrumb` | shadcn/ui | Detail-page trail (agent decision, 2026-11-16) |
| `SettingsNav` | Custom | Grouped Settings secondary navigation; select below `lg` (agent decision, 2026-11-16; superseded the same day by the Settings route tabs, *Settings Page* — not built) |
| `ScopeLine` | Custom | "Showing …" scope statement under the `PageHeader` description on scoped pages (decided 2026-11-16, user) |

### Data Display

| Component | Source | Purpose |
|-----------|--------|---------|
| `MetricCard` | Custom (shadcn Card) | KPI card: 12px label, 20px value with inline delta, up to two footnote lines; no decorative icon chip (amended 2026-11-16) |
| `DeltaBadge` | Custom | "+12.3%" green arrow or "-5.1%" red arrow for trends |
| `UsageTable` | Custom (TanStack Table + shadcn Table) | Sortable, filterable data table with pagination; renders as a card list below the `md` breakpoint (see Responsive Tables) |
| `Tabs` | shadcn (Radix Tabs) | Tabbed views with Arrow/Home/End keyboard navigation and a visible focus ring on triggers and panels (L3b; from 2026-11-16 the Team page, Ranking and the Settings tab rows — the only tabs component) |
| ~~`UserSearch`~~ *superseded 2026-11-26 (LP2): deleted (no importer); the search is `SearchInput` on the LiteLLM users tab and the selected user's usage is the LiteLLM user page (`ProxyUser*` below)* | Custom | Debounced LiteLLM user search with a results table and the selected user's usage; shared by ~~Management → Users (formerly the LiteLLM *Users* tab) and~~ Management → LiteLLM → *LiteLLM users* (Management → Users no longer mounts it: superseded 2026-11-24, unit US1, D-US1) (formerly Settings → LiteLLM *Users*, L3b; moved 2026-11-17, MI-D3) |
| `ProxyUserPageContent`, `ProxyUserSummaryPanel`, `ProxyUserDailyPanel`, `ProxyUserTeamsPanel`, `ProxyUserLinkPanel` | Custom (`Panel` each, own Suspense + ErrorBoundary) | The LiteLLM user page (unit LP2, 2026-11-26): identity, spend and budget, ~~daily spend (table)~~ spend over time (`SpendTimelinePanel`, LP3; the table is its Table view), the combined figure, the user's LiteLLM teams (links to the team page), the linked dashboard person; one read through `use-proxy-user` (`components/litellm/proxy-user/**`) |
| `ProxyTeamPageContent`, `ProxyTeamSummaryPanel`, `ProxyTeamDailyPanel` (LP3), `ProxyTeamLinkPanel` | Custom (`Panel` each, own Suspense + ErrorBoundary) | The LiteLLM team page (unit LP1, 2026-11-25): summary with `BudgetBar` and reset time, models, members (`LiteLLMTeamMembersPanel`), the linked app team and its leads; one read through `use-proxy-team` (`components/litellm/proxy-team/**`) |
| `BudgetBar` | Custom (shadcn Progress) | Thin budget bar: neutral < 80%, warning from 80%, destructive ≥ 100%, percentage as text (decided 2026-11-16, user) |
| `RankingList` | Custom | Ranked list; the rank is rendered by `RankCell` (medal icons for the top three). The % of total bar is `PercentOfTotalBar`, composed in where a page shows shares (the Ranking table, Phase 4.2) — not part of `RankingList` itself (decided 2026-11-06) |
| `SparklineCell` | Custom | Inline trend sparkline for table cells |
| `PercentOfTotalBar` | Custom | Inline bar showing proportion visually in ranking tables |
| `PeriodComparison` | Custom | "vs previous period" compact strip inside the KPI row (amended 2026-11-16) |
| `Panel` | Custom (Card surface) | Titled section: `h2`, description, actions, own Suspense + `SectionBoundary` + skeleton, flush table mode (agent decision, 2026-11-16) |
| `KeyValueList` | Custom | Read-only configuration as `<dl>` (agent decision, 2026-11-16) |
| `TableToolbar` | Custom | One-row table toolbar (agent decision, 2026-11-16) |

### Charts

| Component | Source | Purpose |
|-----------|--------|---------|
| `CostTrendChart` | Recharts | Stacked area chart; `groupBy: 'model' \| 'team'` (loaded with `next/dynamic`, `ssr: false`) |
| `ModelBreakdownChart` | Recharts | Donut chart showing model distribution |
| `SpendTimelineChart` | Custom (Recharts `BarChart`, lazy, in `ResponsiveContainer`) | One bar per UTC day over the whole range; one series, or several stacked. Series colours come from the caller as CSS tokens. `role="img"` with a label that names the metric, the range and the total; a tooltip with the day, each series and the day's total; no animation under reduced motion; `ChartEmptyState` with no data. First used on LiteLLM → Organisation (unit OC1, 2026-11-26) |

Legends are a custom swatch + foreground-text legend (series colour never used as text colour); entry animation ≤250ms and off under `prefers-reduced-motion` (agent decision, 2026-11-16: legend text in model colours failed 4.5:1).

### Filters & Controls

| Component | Source | Purpose |
|-----------|--------|---------|
| `DateRangePicker` | shadcn/ui Calendar + Popover | Date range filter (7d, 30d, 90d, custom) |
| `ModelFilter` | shadcn/ui Select | Dropdown to filter by specific Bedrock model |
| `SpendTimelinePanel` | Custom (`Panel`, `SpendTimelineChart`), `components/litellm/SpendTimelinePanel.tsx` | Spend over time for one LiteLLM entity (unit LP3, 2026-11-26; the LiteLLM user page and the LiteLLM team page). The Organisation chart's rules (*LiteLLM Organisation spend chart*) without a breakdown: *Metric* (Spend, Tokens, Requests), *Bucket size* (Daily, Weekly; Monday-to-Sunday UTC weeks, a part week marked), *View* (Chart, Table), in the URL (`metric`, `bucket`, `view`; a default is not written); one series in the primary token; every UTC day of the range has a slot; an option the rows carry no data for is disabled: 'Not reported by LiteLLM'; below `md` the switches wrap and targets are 44px. It reuses `weeklyBuckets`, the timeline helpers (`organisation/timeline.ts`, moved out of `OrgSpendPanel` by coordinator ruling, 2026-11-26) and the formatters of the Organisation chart; nothing is copied |
| `SearchInput` | shadcn/ui Input | Debounced text filter for tables. From unit LP1 (D-R3-5, 2026-11-25) it takes a `label` (visible unless `hideLabel`), a `maxLength` and a `delayMs` (0 for no debounce), and every search box on a Management page uses it: the magnifier is at the left of the field |
| `FieldHelp` | Custom (shadcn Button and Popover, Lucide `Info`) | An icon-only button beside a field label or a column header, `aria-label="About <field>"`. A click or Enter opens a popover with one or two sentences; Escape or a click outside closes it and focus returns to the button. Never a hover-only tooltip, never a blocking dialog (D-R3-10, 2026-11-25; the user's "modal with a short text"). The text of each field is in this spec (*Team page, round 3*; *Users, round 3*) |
| `NativeSelect` | shadcn (`native-select`), `components/ui/native-select.tsx` | The one native `<select>` of the app (user, 2026-11-26: the arrow on the sign-in Role field 'looks off'; D-F-9). The browser's arrow is off (`appearance-none`); a Lucide `ChevronDown` sits inside the field, 12px from the right edge, and the text has right padding so it never runs under it. Height and radius come from the density tokens (32px, 44px below `md`). Its accessible name, value, options and keyboard behaviour are the native ones. No bare `<select>` elsewhere under `components/**`. The Radix `Select` stays for menus that need rich options |
| `ColumnToggle` | shadcn/ui DropdownMenu | Show/hide table columns |
| `Pagination` | shadcn/ui | Page through table results (default 20 rows); also the sync dialog's groups (unit UP2) and the Gateway audit (unit AD1), 2026-11-27. Both units import `components/table/Pagination.tsx` and do not edit it |
| `CursorPager` | Custom, `components/manage/audit/CursorPager.tsx` | Previous and Next with 'Rows a–b' for a list read by cursor, where no total exists (unit AD1, 2026-11-27; the App audit). It keeps the trail of cursors on the client |
| `TeamEditPage` panels | Custom (`Panel`), `components/manage/team-edit/` | The Edit page of a team (unit TM2): Details, Add member, Team admins (superseded 2026-12-01 by unit TL1: panel **Team leads**), Visibility; from unit TD1 also Delete team |
| `ExportButton` | Custom | Export table data to CSV |

| Test | Proves |
|---|---|
| T-LP15 | `SpendTimelinePanel`: the three switches and their URL parameters; Weekly bars are the sums of their days and the total equals the daily total; an option without data is disabled with "Not reported by LiteLLM"; the Table view shows the same numbers; every UTC day of the range has a slot; the empty state |

  | Test | Proves |
  |---|---|
  | T-FX6 | `NativeSelect`: `appearance-none`, one chevron inside the field, right padding for the text, the accessible name and keyboard behaviour unchanged, disabled and invalid states |
  | T-FX7 | The sign-in Role field, the card sort control and both existing `NativeSelect` exports render it; no bare `<select>` is left under `components/**` |
  | T-FX8 | E2E: the sign-in page at 375px and desktop, axe clean; the chevron's box lies inside the select's box with at least 8px to its right edge |

  *Decisions (unit FX2, 2026-11-26):* **D-F-10** (plan decision, recorded here): `components/settings/access/form-controls.tsx` and `components/litellm/team/native-select.tsx` keep their `NativeSelect` exports as thin wrappers that render this component, so the forms that import them are not edited — reason: the fewest files changed for one visual fix. *Agent decision (W3, FX2 review r1):* those selects take the density tokens and the focus ring of `ui/input` (Rule 40.2), so the access forms' selects go from `h-9` to `h-8` (32px; 44px below `md`) and from the 3px ring to the input's ring, like every other control.

### Status & Feedback

| Component | Source | Purpose |
|-----------|--------|---------|
| `SyncStatusBadge` | Custom (shadcn Badge) | Top-bar sync indicator on `GET /api/sync-status` (live from Phase 4.1). Shows Success / Partial / Error from `SyncStatus.status` (the tone colours the icon only; text stays a text token for 4.5:1), "No sync yet" when the item is missing (Rule 20.9), and neutral "Loading" / "Unavailable" while the request is pending or has failed — never an alert. `aria-label` and `title` carry the status and the last run time in Sydney time with the zone label (*Time display*). ARIA `role="status"` (polite live region) |
| `RefreshButton` | Custom (shadcn Button, Lucide `RefreshCw`) | Top-bar icon-only ghost button beside `SyncCountdown`, `aria-label="Refresh data"` with a tooltip; ~~shown wherever the sync status is shown~~ *(superseded 2026-11-25, D-R3-2, user: "in all Usage and Management pages")*: shown to every signed-in caller on every dashboard page. For a caller who does not see the sync status it invalidates the queries and refreshes the page, and sends no sync-status request. Tooltip: "Reload the data on this page. The next sync from AWS runs on schedule." One click invalidates every query and reloads (*Caching Strategy* — Refresh). The icon spins while any query is fetching and ~~the button is disabled for that time, which is also the click throttle~~ *(superseded 2026-11-25, U-W1)* the button is `aria-disabled` with `aria-busy` for that time, ignores clicks and keeps focus, and a visually hidden status says "Refreshing…" then "Updated" (*Caching Strategy* — Refresh); no spin under `prefers-reduced-motion`. 32px control on desktop, 44px touch target below `md`; never the view's filled primary button (Phase 5 PERF-R, user direction 2026-11-17) |
| `SyncCountdown` | Custom | "Next sync in 42 min" countdown in top bar to `SyncStatus.nextScheduledAt` (required when the item exists — `SyncStatusSchema`, Rule 20.9); an overdue time reads "0 min", never negative; sync status refetches every 5 minutes (*Caching Strategy*). Neutral "Next sync: pending" while loading, when no sync has run, or when the request fails. ARIA `role="timer"` (implicit `aria-live="off"`), so ticks are not announced — never a `status` live region (decided 2026-10-29) |
| `CostEstimateIndicator` | Custom (shadcn Badge) | Subtle outline "Estimated" badge beside a cost whose row has `costEstimated: true` — per-user and per-service proportional estimates (Rule 20.3); built in Phase 4.2. It does not mark `costFinalized: false` |
| `TagCoverageBar` | Custom | Progress bar showing % of tagged usage per team (Phase 4.9b, 2026-12-15): a `role="meter"` with `aria-valuenow` the whole-number percentage and the team name as its label; the percentage is also printed; semantic tokens only |
| `EmptyState` | Custom | Reusable empty state with icon, message and optional CTA; `size="sm"` for one-line empties inside a table or Panel (amended 2026-11-16) |
| `ErrorBoundary` | Custom | Per-section error boundary — one chart failing doesn't crash the page |
| `Skeleton` | shadcn/ui | Loading placeholder for sections taking >300ms |
| `Alert` | shadcn/ui | Inline notices and section errors (agent decision, 2026-11-16) |
| `AlertDialog` | shadcn/ui | Destructive confirmations naming the person, the effect and (bulk) the count; Cancel focused first (decided 2026-11-16, user) |
| `Switch`, `Collapsible` | shadcn/ui | Toggles; disclosure of secondary content (agent decision, 2026-11-16) |

### Identity & Badges

| Component | Source | Purpose |
|-----------|--------|---------|
| `ModelBadge` | Custom | Model name with its assigned color dot |
| `AccountIdBadge` | Custom | Formatted AWS account ID with copy button (123-456-789-012) |
| `UserAvatar` | Custom | Initials avatar, neutral fill, 20px in tables (agent decision, 2026-11-16: per-user colour carried no information and dominated rows; plan D-15) |

### Time display (unit P5T, 2026-12-01)

- One module formats instants: `apps/dashboard/lib/sydney-time.ts`,
  client-safe, moved from `components/litellm/sydney-time.ts` (agent
  decision, 2026-12-01: one formatter, so two pages never disagree).
  It always passes `timeZone: "Australia/Sydney"` and shows the short
  zone name, so the text is the same on the server and in the browser
  and under any process time zone (T-P5T1, T-P5T3).
- Surfaces: `SyncStatusBadge` and the last-run text
  (`lib/format-last-run.ts`), the audit lists (seconds on audit records: superseded 2026-12-02 by AT-D1 below), notifications, the
  Settings → Access sections, the Users panels (last sign-in, invited
  at), the team member panels, and the LiteLLM views, whose text does
  not change (T-P5T4).
- A relative time ("5 minutes ago") keeps the Sydney time in its
  `title`. `SyncCountdown` is a duration and is not changed.
- A UTC calendar day is never passed to the formatter: rollup days,
  chart axes and the date range keep their day and their "UTC" label
  (Rule 20.1, 20.15; T-P5T2).
- **Audit records show seconds (unit AT1, 2026-12-02).**
  - **AT-D1 — an audit record's time shows seconds** *(user, 2026-12-02,
    through the coordinator: "an instant on an audit record needs seconds
    for ordering and forensics")*. Text: `1 Dec 2026, 14:05:09 AEDT`, from a
    second function in `lib/sydney-time.ts`. It is used by every list of
    audit records (the Audit log on Management → Audit, and any other list
    of audit records). This supersedes, for audit records only, the P5T
    sentence that the audit list uses the minute form.
  - **AT-D2 — every other instant keeps minutes** (last run, last sign-in,
    notifications, invites). `formatSydneyTime`, `formatSydneyDate` and
    `sydneyTitle` do not change.
  - **AT-D3 — the same rules as P5T.** Sydney zone with its label, the same
    text on the server and in the browser, and a bare `YYYY-MM-DD` or a
    missing value gives the fallback, never a shifted day (Rule 20.1,
    20.15).
  - **AT-D4 — unchanged:** API answers and the CSV export stay ISO 8601
    UTC; the order of the list is the server's.
  - **Tests (AT1).**
    - **T-AT1** (unit, one row per class) the seconds form for an instant in
      AEDT, one in AEST, one that is the next day in Sydney, one with
      single-digit seconds (zero-padded), a bare day and a null (fallback).
    - **T-AT2** the existing `sydney-time` tests pass unedited.
    - **T-AT3** (component) the Audit log's Time cell shows seconds; two
      records of the same minute read differently.
    - **T-AT4** e2e (`manage-audit.spec.ts`): a Time cell matches the form
      with seconds and the zone label. Written and listed.
- **Agent decisions (2026-12-01, unit P5T).** `formatSydneyTime` gives
  date and time (`1 Dec 2026, 14:05 AEDT`); `formatSydneyDate` gives the
  date of an instant with its label (`1 Dec 2026 AEDT`), for the surfaces
  that showed a date only (last sign-in, created, granted, invited, SSO
  since, a budget reset request); `sydneyTitle` is the `title` of a
  relative time. Reason: Rule 20.15 asks for the zone label on every
  instant, and the Sydney date can differ from the UTC date. A bare
  `YYYY-MM-DD` passed to either function returns the fallback, never a
  shifted day (T-P5T2). The Settings audit list shows date and time in
  one cell under the header "Time" (it showed only `HH:MM:SS` under
  "Time (UTC)"; the range now spans days; minute form superseded 2026-12-02 by AT-D1: audit records show seconds). Budget reset requests no
  longer use the browser's zone.
- The zone is not configurable in v1 (agent decision, 2026-12-01: LD20
  names one zone; a `display.timeZone` key is a later amendment).
- No other file formats an instant: a structure test fails on
  `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString` or
  `Intl.DateTimeFormat` outside the formatter and the UTC-day helpers
  it lists by path (T-P5T5).

### Accessible names on the shell (unit P5L, 2026-12-01)

WCAG 2.5.3 Label in Name: when a control shows text, its accessible
name **begins with that text** and then states the purpose (T-P5L1,
T-P5L2). The controls, as axe 4.14 reports them on the nav pages:

| Control | Visible text | Accessible name |
|---|---|---|
| Sidebar brand link | `LLM Usage Lens` | `LLM Usage Lens — go to overview` |
| User menu | the initials | `<initials> — open user menu` |
| Date presets | `7D`, `30D`, `90D` | `7D — last 7 days`, `30D — last 30 days`, `90D — last 90 days` |
| Search | `Search…` and, where shown, the shortcut `⌘K` | `Search… ⌘K — search pages` |
| Custom range, with a range chosen | the range, e.g. `Jan 10 – Jan 20` | `Jan 10 – Jan 20 — custom date range` (without a range: `Custom date range`, unchanged) |
| Manage users → *Add to team* (not on the shell; axe 4.14 reports it) | `Add to team` | `Add to team — <person name>` |

A control axe 4.14 reports that is not in this table gets the same rule
and a row here (agent decision, 2026-12-01: the task's fix, applied
uniformly). The last two rows were added in unit P5L: the custom-range
trigger follows the same rule when it shows a range, and *Add to team*
is fixed here rather than listed for P5S1, because turning the rule on
for the whole suite would otherwise fail CI on Manage users (agent
decision, 2026-12-01). axe 4.14 tags the rule `wcag21a` (no longer
experimental), so the suite scans with `wcag2a`, `wcag2aa` and
`wcag21a`. `@axe-core/playwright` is `~4.14`; the suite stays clean of
serious and critical violations on every nav page, now including
`label-content-name-mismatch` (T-P5L3). An icon-only control keeps its
`aria-label` as before (Rule 60.30).

### Section states (units P5S1, P5S2; 2026-12-01)

A **section** is each titled region of a page (a `Panel`, or a table,
chart or form with its own heading). Every section has:

1. **A boundary** — `Panel` or `SectionBoundary`. A failing read shows
   "Couldn't load <title>." with Retry inside that section only; the
   other sections render (T-P5S1). Retry runs the read again and a new
   date range clears the error (T-P5S2).
2. **A skeleton** shaped like its content while it loads.
3. **An empty state**, where it lists or charts rows: `EmptyState` with
   one sentence that says what is empty and for which range or scope,
   and the next step when there is one. It is not the error state, not
   a blank panel and not a skeleton that never ends (T-P5S3). "Never
   synced" is a neutral message (Rule 20.9; T-P5S4).

For a caller with a scope, the empty state is the text of a truly
empty list: it never says or implies that rows exist outside the scope
(Access Control — *Enforcement*; T-P5S5). A form section with no list
has no empty state. (Agent decisions, 2026-12-01: the definition, so
"every section" can be counted; one failure case per page and one empty
case per section class, Rule 60.24a.)

*As built for the Usage pages (unit P5S1; agent decisions, 2026-12-01):*
every Usage section reads in the browser (TanStack Query), so Retry
refetches through the query and `refreshOnRetry` is not needed there; a
section whose data comes from its parent's one read gets no skeleton of
its own. The empty sentence names what is empty and the range: "No
<what> with usage between <from> and <to>" (lists) or "No <what> between
<from> and <to>." (charts) [the range is what the reader can change]. The
Overview KPI row keeps real-sum zeros for an empty range and "—" for a
missing value [Rule 20.12 forbids 0 only for a missing value; an empty
range really sums to 0]. A chart's empty state is decided at the call
site, so the shared `ChartEmptyState` of the other charts is unchanged.

### Team leads from the member list (unit TL1, 2026-12-01)

Access Control — *Team leads from the member list* decides the behaviour.
The panel's title is **Team leads**. One table: Person (name, email
below), Role (a `Badge`: Team lead, Member; "Managed in Entra" beside an
SSO lead), and one action per row as a small secondary button (**Make
team lead**, **Make regular member**, **Remove as lead**). The change is
announced in a status line ("Jane Doe is now a team lead of Platform").
Below `md` the rows are cards with the same action. The search of D-TL-4
is a labelled input with its results as a list; each result has the same
button. No dual list and no drag: one button per person is the shortest
path and works with a keyboard.

### Team page member list (unit TMV1, 2026-12-01)

The user, 2026-12-01: "in member section, I would like to see the role
for each memeber, option to sort data, and the date on join, plus spents".

- **TMV-D1 — Columns.** Member, **Role** (Team lead or Member), **Joined**,
  Spend, Budget, Actions. Role and Joined come from the app's records: a
  team scope on this team (added here or from Entra), and the creation
  time of the membership. They are read per request and never cached
  (Rule 60.10). The role comes from the team scope alone: a holder of
  this team's scope with no membership record shows "Team lead" and
  Joined "—" (coordinator ruling, 2026-12-02, TMV1 review). A row with
  neither (a LiteLLM-only member) shows "—" in both.
- **TMV-D2 — Joined** is an instant shown as a Sydney date with its zone
  label, through `lib/sydney-time.ts` (Rule 20.15).
- **TMV-D3 — Spend** is the figure the row already has: the member's
  LiteLLM-reported spend in this team, or for a team with no LiteLLM team
  the member's share of the member sum (App Teams spec). No new figure
  and no new LiteLLM call. An absent figure is "—", never `0`.
  *Coordinator ruling, 2026-12-02 (unit TMV1)* [reason: the user's ask
  covers both team kinds; `components/settings/access/` is TL1's]: the
  linked team's list is `MembersPanel`; a team with no LiteLLM team gets
  the same columns and sort on the member table its Team page already
  shows, the Spend panel's member-sum table (`MemberSpendTable`, opt-in,
  so Cost by team's sum of members renders as before). Role and Joined
  are added to the member rows of `/api/litellm/teams/[teamId]/members`
  and to the unlinked team's member sum of `/api/litellm/teams/[teamId]`,
  per request after the scope check. *Amended by coordinator ruling,
  2026-12-02 (TMV1 review):* the unlinked team's answer carries them for
  every caller of that route (the same scope check and audience),
  including Cost by team's sum of members for an open team, which does not
  render them; the Organisation route and a linked team's member sum
  carry neither [stripping them on `include=memberSum` would also strip
  the Team usage page, which sends it]. No new route and no new LiteLLM
  call.
  *Agent decision, 2026-12-02 (TMV1):* a spend hidden by the Organisation
  cap (LD23) keeps its words, "Hidden until per-user reporting is
  approved", in both tables [the hidden figure is named in text, coordinator
  ruling 2026-11-17, checked by `e2e/litellm-a11y.spec.ts`]; "—" is for a
  figure that is otherwise absent. Neither is ever `0`.
- **TMV-D4 — Sorting.** Every column but Actions sorts, with the one
  `SortableHeader` and its own URL keys `msort` and `mdir`; in the
  browser, on the rows already sent. Missing values last, "No limit" as
  the largest budget, ties by name (the rules of *Sorting the
  Organisation tables*, OS-D3). With no parameter the order is today's.
- **TMV-D5 — Below `md`** the cards follow the order, show Role and
  Joined, and get no sort control (as OS-D5).
- **TMV-D6 — The role is shown, not changed, here.** A caller who may
  edit the team gets the existing link to Team edit [reason: the change of role is an access write with its own confirmation and version, which belongs on Team edit, not in a read table].

| Test | Proves |
|---|---|
| T-TMV1 | The member rows carry `role` and `joinedAt` for the callers who may read the list; scope is checked before the read; the values are not cached (two reads after a grant differ) |
| T-TMV2 | Role: a lead added here, a lead from Entra, a member; a LiteLLM-only row shows "—"; a scope holder with no membership record shows "Team lead" with Joined "—" |
| T-TMV3 | Joined: the Sydney date with the zone label; "—" when absent |
| T-TMV4 | Spend: linked and member-sum teams show the figure the page already had; absent is "—" |
| T-TMV5 | The sort function: one row per class (text, date, money, missing, "No limit", ties) |
| T-TMV6 | The headers are buttons with `aria-sort`; the URL keys are `msort` and `mdir`; no parameter keeps today's order; the cards follow |
| T-TMV7 | E2E: sort by Joined and by Spend on the Team page; axe |

### Price missing (unit PM1, 2026-12-01)

A model's cost with `priceMissing` is never shown as `$0.00` (Data Model —
*Price fields in the schema*; "gaps are never zero"). Agent decisions (reason: one rule for every figure, so a gap is
never read as a price of zero; Data Model — *Price fields in the schema*):

- **PM-D1 — A cell.** A table cell, a breakdown row or a KPI for one
  model shows the text **Price missing** with a `FieldHelp` ("No list
  price is recorded for this model yet. The cost appears once Cost
  Explorer reports it."). It sorts as a missing value, last.
- **PM-D2 — A sum.** A total, a KPI or a row that sums entries of which
  some are `priceMissing` shows the sum of the others and the text
  "incomplete" with the count ("1 model has no price today"). Text and an
  icon, never colour alone.
- **PM-D3 — A chart.** The point is absent, not zero; the chart's note
  says so.
- **PM-D4 — The API carries it.** Every route that returns or sums model
  cost returns `priceMissing` on a model entry and `priceMissingCount` on
  a sum (0 when none). The read type of the rollup does not change.
- **PM-D5 — Where.** Only today's rollup can carry the flag; a range that
  ends before today never shows the marker.
- **PM-D6 — As built (agent decisions, 2026-12-02, unit PM1).**
  `priceMissingCount` is the number of **distinct models** without a
  price among the entries a figure sums ["1 model has no price today"
  counts models, not accounts or days]. A change against the previous
  period is not shown while the current sum is incomplete; the note
  stands in its place [a partial sum against a whole one would read as a
  drop]. A share of a total stays computed from the priced amounts, and
  the total carries the note. A CSV export writes **Price missing** in a
  one-model cost cell, and a sum keeps its number with a column
  **Models without a price** [a file is read without the note]. The
  figures built from the rollup's top-level `cost` (Ranking without a
  model filter, a department's team trend, the combined LiteLLM and
  Bedrock figures) count the flagged models of the same rollups.
  The per-user and per-service estimates are not affected: a flagged
  entry has none (Data Model — *Price fields in the schema*).
  *Coordinator ruling, 2026-12-02 (PM1 review)* [reason: a partly priced
  sum is real money plus a known gap; hiding either is wrong]: a row for
  one model whose entries are only partly flagged (a new model over a
  multi-day range) shows the priced sum with the **incomplete** note and
  its count; it shows **Price missing** only when every entry is flagged
  (Ranking with a model filter and the model breakdown alike). The
  combined LiteLLM and Bedrock figures show the note beside the Bedrock
  amount and hide the billed-versus-reported difference while the count
  is above 0. A department's team trend leaves a team's point out on a
  day it has a flagged model, as the daily trend does (strict PM-D3), and
  the chart note says so.

| Test | Proves |
|---|---|
| T-PM1 | The aggregation functions: an entry with `priceMissing` adds nothing to a sum and raises `priceMissingCount`; a range without today has count 0 |
| T-PM2 | Each route that returns model cost carries the flag and the count (one case per route in the unit's inventory) |
| T-PM3 | A cell shows "Price missing" with its help, never `$0.00`; it sorts last |
| T-PM4 | A sum shows the amount, "incomplete" and the count; with count 0 nothing is added |
| T-PM5 | A chart draws no point for the entry and shows the note |
| T-PM6 | E2E: with one flagged entry today, Overview and Cost by team show the marker; axe |

### CommandMenu with real data (unit P5C, 2026-12-01)

*Agent decisions (reason: the menu adds no server surface and cannot
show more than the pages do, Rule 10.3):*

- **P5C-D1 — No new route.** The menu reads the list routes the pages
  already use (departments, teams, services, users), through TanStack
  Query with the pages' own query keys, on the first open and not before.
  Each route keeps its own scope rule, so the menu can show nothing a
  page would not.
- **P5C-D2 — Groups.** Pages (as today), then Departments, Teams,
  Services and Users for a caller whose navigation shows those pages; a
  lead gets Pages and the teams of Management → Team; a user gets Pages.
  A group the caller may not see makes no request.
- **P5C-D3 — An entry** shows the name and its kind, links to the detail
  page when one exists and otherwise to the list page filtered to the
  name, and keeps the date range (as the page entries do). *Agent decision (2026-12-08, unit P5C; reason: P5C adds no page
  change, and Services and Users have no detail page and no name filter
  on their list pages):* a service or user entry opens its list page with
  the date range; a department or team entry opens its detail page; for a
  lead, a team entry opens Management → Team's team page.
- **P5C-D4 — Size.** cmdk filters in the browser; each group shows at
  most 8 matches and "n more: keep typing". Users are searched from 2
  typed characters on.
- **P5C-D5 — States.** Loading (a skeleton row per group), an error per
  group ("Could not load teams", the other groups still work), and no
  match ("No results found.").

| Test | Proves |
|---|---|
| T-P5C1 | No request before the first open; one per group after it, with the pages' query keys |
| T-P5C2 | Groups by role: a global reader, a lead, a user; a hidden group makes no request |
| T-P5C3 | An entry's link: detail page or filtered list, with the date range |
| T-P5C4 | At most 8 matches per group and the "n more" line; users from 2 characters |
| T-P5C5 | Loading, one group failing, no match |
| T-P5C6 | E2E: open with the keyboard, type a team name, Enter opens it; axe on the open menu |

### Route-level states (unit UI1, 2026-12-15)

Agent decisions (Rule 00.3) from the project review of 2026-12-15, findings
U1 to U5. A hidden route answers `404` by design (*Navigation (Sidebar)*),
so the not-found page is a routine screen, not an edge case.

- **Not found.** `app/dashboard/not-found.tsx` renders inside the shell
  (sidebar and top bar stay): an `EmptyState` titled "Page not found", the
  line "This page does not exist, or you do not have access to it.", and
  one link, "Go to Overview" (the caller's landing page). The top bar's
  title is "Page not found". The same text for a missing page and a hidden
  one (Access Control — the hidden `404`). `app/not-found.tsx` covers
  routes outside `/dashboard` with the same text and a link to the app
  root, without the shell.
- **Error.** `app/dashboard/error.tsx` renders inside the shell: an `Alert`
  titled "Something went wrong", the line "The page could not be loaded.",
  and a "Try again" button that calls `reset()`. It never shows the error
  message or digest text beyond Next's digest id. `app/global-error.tsx`
  is the same content with its own `<html>` and `<body>`, for a failure in
  the root layout.
- **No route-level `loading.tsx`.** Sections keep their own Suspense and
  skeleton (Rule 40.4); a page-level spinner would hide the shell.
- **Document title.** The root layout sets `title.template` "%s · LLM
  Usage Lens" with the default "LLM Usage Lens"; every page sets its title
  from the same source as the top bar's page title (`lib/nav.ts`). A detail
  page uses its section's title, not the record's name (no user data in the
  tab title). WCAG 2.4.2.
- **Skip link.** The first focusable element of the dashboard layout is a
  link "Skip to content" to `#main-content`, visually hidden until
  focused, with the standard focus ring. WCAG 2.4.1.
- **Touch size.** The date-range preset pills use the control height on
  desktop and the 44px touch target below `md`, like `Button` and
  `PageTabs` (*Layout*). *Amended 2026-12-16 (agent decision, fix after CI;
  reason: 32px pills inside the segmented group's padding made the top bar
  59px, past the one-row bar of RV1 D4, `e2e/responsive.spec.ts`):* on
  desktop the segmented group is the control and the pills keep their
  compact 28px height inside it; below `md` each pill is 44px. The skip link
  has no padding until focused, so while hidden it is no target.
- **One switch.** Every `role="switch"` control is the `Switch` of
  `components/ui/`; no component builds its own.

Tests: T-UI1-1 the not-found page's text, link and shell, for a missing
route and for a route hidden from the caller's role (e2e); T-UI1-2 the
error page renders its text and "Try again" calls `reset` (unit);
T-UI1-3 the global error page renders without the layout (unit); T-UI1-4
each nav item's page has its own document title and the template applies
(unit on the metadata, one e2e check); T-UI1-5 the skip link is the first
tab stop and moves focus to the main region (e2e); T-UI1-6 the pills carry
the touch-size classes (unit); T-UI1-7 no component file other than
`components/ui/switch.tsx` declares `role="switch"` (structure test).

### Accessibility audit (unit P5A, 2026-12-01)

The audit is a written inventory first (every page and dialog, by role),
then tests, then fixes. The floor (`e2e/accessibility.spec.ts`: no serious
or critical axe violation) is never lowered and no rule is disabled.
*(Superseded 2026-12-08, unit P5A: the floor is now no violation of any
impact under the WCAG 2.0, 2.1 and 2.2 A and AA tags, per role, on every
page and on each listed dialog state; T-P5A6.)*

| Test | Proves |
|---|---|
| T-P5A1 | Contrast: every text token pair in `app/globals.css` meets 4.5:1 (3:1 for large text and control borders), computed from the tokens in a unit test |
| T-P5A2 | Keyboard: on each page, Tab reaches every interactive element in a sensible order and nothing traps focus; each dialog returns focus to its opener |
| T-P5A3 | Names: every icon-only button, chart and status indicator has an accessible name (a component-level scan plus the per-page axe run) |
| T-P5A4 | Focus rings: visible, at least 2px and 3:1, kept in forced-colors mode; every `outline-none` in `components/**` sits on an element that also has a `focus-visible` ring (a structure test) |
| T-P5A5 | Live regions: a dynamic update is announced once (`aria-live`), and `SyncCountdown` stays a silent timer |
| T-P5A6 | axe with WCAG 2.0, 2.1 and 2.2 A and AA tags, no violation of any impact, on every page per role and on every dialog state the inventory lists |
| T-P5A7 | The inventory has no open row: each finding is fixed, or recorded in the spec as accepted with its reason |

**Inventory and findings (2026-12-08, unit P5A; T-P5A7).** The inventory
covered 37 pages by role (`lib/nav.ts`, `e2e/role-landing.spec.ts`), about
35 dialogs, sheets, menus and popovers, 6 charts and about 45 live regions.
Findings, each fixed below unless marked accepted:

| # | Finding | Result |
|---|---|---|
| A1 | `--color-ring` was translucent (1.76:1 on the card) and about 17 components used it, or `focus:` instead of `focus-visible:`, for their focus ring | Fixed: one opaque ring token and the focus ring rule below |
| A2 | No focus indicator in forced-colors mode (rings are box shadows) | Fixed: the forced-colors rule below |
| A3 | `--color-warning-foreground` and `--color-success-foreground` on their fills under 4.5:1 | Fixed: tokens below |
| A4 | `--color-model-haiku` 2.49:1 on the card | Fixed: token below |
| F1 | `aria-hidden-focus` on the sidebar wrapper while a menu is open | Fixed: non-modal `DropdownMenu` |
| F2 | Dialog and sheet Close button under the 24px target size | Fixed: `size-6` |
| F3 | Calendar day buttons' names did not begin with the visible number | Fixed: day label below |
| F4 | Dialogs and sheets opened by state (no `DialogTrigger`) dropped focus to the page on close | Fixed once in the shared dialog, sheet and alert-dialog content |
| F5 | Command menu did not return focus to its opener | Fixed: below |
| R1 | No axe row runs as a real team Lead | Accepted: the e2e harness cannot forge Lead scope (it lives in DynamoDB); `internal-org-admin` stands in, as before |

**As built (agent decisions, 2026-12-08, unit P5A; Rule 00.3).**

- **Tokens** (`app/globals.css`, the one source; ratios on `--color-card`
  `#FFFFFF` unless noted): `--color-warning-foreground` `#FFFFFF` ->
  `#0F172A` (3.19 -> 5.60:1 on `--color-warning`);
  `--color-success-foreground` `#FFFFFF` -> `#0F172A` (3.77 -> 4.74:1 on
  `--color-success`); no component paints text with these two tokens today,
  so fills, icons and arrows stay as they were. `--color-ring`
  `rgba(79,70,229,0.35)` -> `#4F46E5` (opaque, the `--color-focus-ring`
  value: 1.76 -> 6.29:1 on the card, 1.73 -> 6.01:1 on the background).
  `--color-model-haiku` `#14B8A6` -> `#0D9488` (2.49 -> 3.74:1); still teal,
  distinct from every other model, team and LiteLLM series hex; the
  per-model table above and the Data Model's model table carry the new value.
- **Focus ring rule:** every `outline-none` in `components/**` and `app/**`
  sits with `focus-visible:ring-2` (or `ring-[3px]`) and `ring-focus-ring`
  (`ring-sidebar-ring` in the sidebar). `ring-ring` and `ring-ring/NN` are
  gone from components; `focus:` ring variants became `focus-visible:`
  (Dialog and Sheet Close, command menu trigger).
- **Forced colors:** `app/globals.css` ends with `@media (forced-colors:
  active) { :focus-visible { outline: 2px solid Highlight; outline-offset:
  2px } }`, unlayered so it beats the `outline-none` utility.
- **Close target (F2):** the Dialog and Sheet Close buttons are `size-6`
  (24 by 24 CSS px, WCAG 2.5.8) with the 16px icon centred and the offset
  moved from `top-4 right-4` to `top-3 right-3`, so the icon stays put.
  *(Amended 2026-12-08, unit P5R, P5R-D2:)* from `md` up they stay 24px;
  below `md` they reach `--spacing-touch` (44px), the touch-target rule of
  *Layout*.
- **Day buttons (F3):** `Calendar` sets `labelDayButton` to
  `d, EEEE, MMMM do, yyyy` plus `, today` and `, selected` (for example
  `29, Sunday, November 29th, 2026, selected`), so the accessible name begins
  with the visible day number (WCAG 2.5.3, *Accessible names on the shell*)
  and still holds the full date that the DateRangePicker tests find.
- **F4 (focus return):** dialogs and sheets mounted by state have no
  `DialogTrigger`, so Radix had nothing to return focus to. The shared
  `DialogContent`, `SheetContent` and `AlertDialogContent` remember the element
  focused at open and restore it on close while it is still in the page; a
  caller's own `onCloseAutoFocus` that calls `preventDefault` keeps control
  (the mobile sidebar sheet, the command menu).
- **F1 (aria-hidden-focus):** the shared `DropdownMenu` is `modal={false}` by
  default. A modal Radix menu aria-hides every sibling of its portal, and the
  sidebar wrapper holds focusable links; a non-modal menu hides nothing.
  Escape, outside click and focus return stay with Radix; the cost is that
  the page behind a menu stays scrollable and an outside click also reaches
  its target. Only `UserMenu` and `ColumnToggle` use it; neither has an item
  an outside click can trigger, and no page relies on the menu's scroll lock.
- **Command menu focus return (found by the full e2e):** the menu is opened
  by state (the Search button or ⌘K/Ctrl+K), so Radix had no trigger to
  return to. It remembers the element focused at open and restores it on
  close (`onCloseAutoFocus`), falling back to the Search button; the
  shared `CommandDialog` passes `onCloseAutoFocus` through.
- **T-P5A5 measures announced text:** a live region counts as announcing
  when its text changes, not when its DOM is re-rendered with the same
  text. One refresh changes exactly one region's text (the refresh
  button's announcer); the sync badge keeps its text (20 of 20 runs).

- **FU1-D4 — focus returns from a nested dialog** *(unit FU1, 2026-12-09;
  agent decision; P5A WARN)*. F4's rule (the shared dialog, sheet and
  alert-dialog content remember the focused element at open and restore it on
  close) also holds when the dialog is opened from inside another dialog: the
  nested dialog's opener is a control inside the parent, so on close focus
  lands there, not on `<body>` and not on the parent's own opener, and the
  parent stays open and keeps its focus trap. No new code is expected;
  the row proves it and fails if `useReturnFocus` regresses. **Test
  T-FU1-6:** open dialog A from a button, open dialog B (a `Dialog` and an
  `AlertDialog`) from a button inside A, close B with Escape and again with
  its Close/Cancel control: focus is on B's opener inside A and A is still
  open; then close A: focus is on A's opener.

### Responsive checks (unit P5R, 2026-12-01)

| Test | Proves |
|---|---|
| T-P5R1 | No horizontal scroll at 375, 768, 1024 and 1440 on every page per role (the existing check, extended to the pages added since) |
| T-P5R2 | Charts: at each breakpoint every chart's drawn width equals its container's, and a resize redraws it |
| T-P5R3 | Sidebar: an overlay sheet below `md`, the icon rail and the full rail at the widths the spec names; the top bar is found by `getByRole("banner")` *(amended 2026-12-09, unit FU1, FU1-D2: it was `[data-slot="sidebar-inset"] > header`, which was not a landmark)* |
| T-P5R4 | Touch targets: below `md` every interactive element is at least 44 by 44 CSS pixels, or has 44px of spacing (measured in the browser) |
| T-P5R5 | `prefers-reduced-motion`: with the preference set, no animation or transition runs longer than the reduced-motion base rule allows, on every page |

**As built (agent decisions, 2026-12-08, unit P5R; Rule 00.3).**

- **P5R-D1 — the sidebar's form by width** (T-P5R3; the spec names no
  icon-rail width, *Layout* only says "collapsible to a 48px icon rail,
  persistent on desktop, overlay sheet on mobile"): below `md` (768) the
  sidebar is an overlay sheet and the content starts at the left edge;
  from `md` up it is the 224px rail, and the 48px icon rail is the
  user's Collapse at any desktop width, never forced by width. The
  top-bar sidebar toggle shows only below `md`, where it opens the sheet;
  from `md` up the sidebar footer's Collapse / Expand button (and the rail
  edge) toggles the rail, and the top bar has no toggle
  (`components/layout/AppHeader.tsx`). As built:
  `components/ui/sidebar.tsx` (`SIDEBAR_WIDTH` 14rem, `SIDEBAR_WIDTH_ICON`
  3rem, `SIDEBAR_WIDTH_MOBILE` 18rem for the sheet). Reason: the spec
  follows the code, which is not a defect; forcing an icon rail at a width
  would be a new design.
- **P5R-D2 — touch targets below `md`** (T-P5R4): the calendar's day
  buttons reach `--spacing-touch` below `md` (they were 36px wide), and the
  date-range popover still fits 375px; from `md` up they keep their compact
  size. The dialog and sheet Close button: see *Accessibility audit*, F2
  (amended). The page groups already met 44px or the spacing rule.
- **P5R-D3 — one row per layout class** (T-P5R1, Rule 60.24a): the four
  widths are the spec's four breakpoints and each is a layout class (sheet
  below `md`, the rail from `md`, `lg`, and the `1440` compact top bar);
  a page already measured by the nav loop at the same width is not
  measured again.
- **P5R-D4 — open and close motion is off** (T-P5R5). The `animate-in`,
  `animate-out`, `fade-*`, `zoom-*` and `slide-in-from-*` classes on
  Dialog, Sheet and popovers come from shadcn/ui and need `tw-animate-css`,
  which is not in the stack, so no open or close motion runs. Accepted for
  v1 with no new dependency (Rule 40 stack): the dashboard reads the same
  without the motion, and the reduced-motion base rule stays pinned by
  T-P5R5 for the motion that does run (transitions, spinners, charts).
  Revisit: *Open and close motion for overlays* in
  `docs/future-improvements.md`.
- **FU1-D2 — the top bar is the page's banner landmark** *(unit FU1,
  2026-12-09; agent decision; follow-up to T-P5R3)*. `AppHeader`'s
  `<header>` sat inside `SidebarInset`, which rendered `<main>`; a
  `<header>` inside `<main>` is not a banner, and `role="banner"` on it would
  break axe's `landmark-banner-is-top-level` (a banner nested in another
  landmark), a rule the floor never disables. **Move out, not `role="banner"`:**
  `SidebarInset` (`components/ui/sidebar.tsx`) now renders a `<div
  data-slot="sidebar-inset">` and `app/dashboard/layout.tsx` wraps the
  content container in `<main id="main-content">`, so the header is a direct
  child of the inset `<div>` and the one `<main>` is its next sibling. Reason:
  the header stays where it was (sticky, same classes, same
  `[data-slot="sidebar-inset"] > header` selector, same inset geometry),
  `getByRole("main")` still contains every page's content, and the page gains
  exactly one banner and one main with no ARIA override. The T-P5R3 locator
  for the top bar becomes `page.getByRole("banner")` (it is the only banner on
  a dashboard page); the other specs that use `[data-slot="sidebar-inset"] >
  header` (`role-landing.spec.ts`, `litellm-a11y.spec.ts` `header + *`) keep
  working and may move to the role. **Test T-FU1-4:** on a dashboard page
  `getByRole("banner")` has count 1 and holds the page title and the account
  menu; `getByRole("main")` has count 1 and does not contain the banner; axe
  (WCAG tags, all impacts) still reports nothing on the shell (T-P5A6); the
  sidebar sheet and rail checks of T-P5R3 pass unchanged.
- **FU1-D3 — CommandMenu copy** *(unit FU1, 2026-12-09; agent decision; P5C
  nits)*. The input placeholder "Search pages…" is stale since the menu also
  searches departments, teams, services and users (P5C-D2); it becomes
  "Search pages, teams, users…". The trigger button keeps "Search…" and its
  accessible name (WCAG 2.5.3, the visible text is in the name). The
  per-group error line ("Could not load teams", P5C-D5) becomes a
  `role="status"` region, like the loading row beside it, so the failure is
  announced once when it appears (T-P5A5; the region counts as announcing by
  its text change). The comment above `CommandMenu` that says "v1 is a
  skeleton search over the nav destinations only" is removed (it is wrong
  since P5C). No e2e or unit test reads the old placeholder (grep of
  `apps/dashboard/e2e`, `components`, `test`, `app`, `lib`: the only other
  "Search pages" hit is an unrelated field in the LiteLLM team-links
  section). **Test T-FU1-8:** the open menu's input has the placeholder
  "Search pages, teams, users…"; a failing group renders its line inside a
  `role="status"` element and the other groups still work.

### Layout defects on small and medium screens (unit RV1, 2026-12-03)

- **RV-D1 — find before fixing** *(user, 2026-12-03: "debug it with
  Playwright")*. A sweep spec signs in as `internal-admin` on the seeded
  e2e data and visits every page of the inventory at **375, 768 and
  1024**: the sidebar pages; one detail page and one edit page of each
  kind (department, team, Team edit, user, LiteLLM team, LiteLLM user);
  every Settings and LiteLLM route tab; My usage, Account, sign-in; and
  each page's dialogs and sheets, opened. For each page and width it
  writes its measurements and one full-page screenshot to the run folder
  under `temp/` (never committed). **The team, user and LiteLLM pages
  come first** (user, 2026-12-03, "Chech teams, user, litellm pages"):
  the Usage pages Cost by team, a team, Cost by user and Team usage, and
  the Management pages Team, a team, Team edit, Users, a user, LiteLLM
  with each tab, a LiteLLM team or user, and Organisation. Their
  screenshots are all read, flagged or not; the other pages follow in a
  second stage.
- **RV-D2 — what a defect is** *(agent decision; reason: each class is a
  box measurement a browser can fail)* (each measured in the browser):
  1. the document scrolls sideways;
  2. an element's box ends beyond the viewport's right edge and an
     ancestor hides the overflow, so content is cut off — except inside
     a table's own horizontal scroller;
  3. two interactive elements overlap;
  4. text is cut by `overflow: hidden` with no ellipsis rule;
  5. a row of tabs or header actions wraps so that an item is hidden or
     falls outside its bar;
  6. whatever the user names, reproduced first (user, 2026-12-03: "Chech
     teams, user, litellm pages", and the member table's rows "breaking in
     multiple lines");
  7. **a table row that breaks into several lines** (user, 2026-12-03:
     "the table with member, the rows are breaking in multiple lines and
     looks ugly"): a body row taller than two text lines, a cell other
     than the entity cell with more than one line, or row actions that
     sit on more than one line.
- **RV-D3 — how a defect is fixed** *(agent decision; reason: the fix
  uses what the spec already sets, so no page drifts from the shell)*.
  With the layout primitives and the
  tokens (*Layout*, Rule 40.2, 40.6): a wide table scrolls inside its own
  wrapper or is a card list below `md`, as the other tables are; a form
  keeps the 72ch measure and shrinks (`min-w-0`), it never sets a fixed
  width; header actions wrap under the title or collapse into the row
  menu. No per-page override of a primitive's size, no page-level
  max-width, and nothing is hidden at a width to pass.
- **RV-D4 — every fixed defect leaves a check** *(agent decision; reason:
  a layout defect found by hand returns unless a test fails on it)*. Each class found gets an
  assertion in `e2e/responsive.spec.ts` on the pages concerned, red
  before the fix. The checks measure boxes; they do not compare
  pictures. The sweep spec stays as a tool, skipped unless
  `E2E_SWEEP=1`, so CI time does not change.
- **RV-D5 — local browser runs** *(user, 2026-12-03; an exception to "no
  local e2e", 2026-11-30, for this unit only)*. RV1 runs the sweep spec
  and `e2e/responsive.spec.ts` locally, each alone, inside the e2e lock,
  headless (Rule 70.11). No other spec, no full run. Never while ET1
  holds the e2e lock; RV1 merges `main` after ET1 lands.
- **RV-D6 — the list is shown before the fix** *(agent decision; reason:
  the user's defect must be proved on the list before any component
  changes)*. The worker's `defects.md` (page, width, class, the
  screenshot's path, the file to change) goes to the coordinator, who
  shows it to the user; the user's defect must be on it before components
  are edited. Part 1 writes `temp/run-rv1/defects.md`. At this checkpoint
  the coordinator shows it to the user and settles which files part 2 may
  edit, and gives a yes or no on any file on the E2E budget's shared list
  (Rule 70.12: `components/layout/**`, `components/ui/**`,
  `app/globals.css`, ...). No component is edited before that.
  *The checkpoint's outcome (the user, 2026-12-03):* part **2a** fixes the
  row-and-actions defects of the team, user and LiteLLM tables (D1 the Team
  page member list, D5 the Users People table, D6 the LiteLLM users table,
  D7 the LiteLLM team members table, with a card list below `md`) in their
  component files only; no shared file (`components/layout/**`,
  `components/ui/**`, `app/globals.css`). Part **2b**, after the weekly
  reset (7 Dec), takes the column-crush and top-bar defects (D2, D3, D3b,
  D4, with the shared files and the full CI e2e), D8 (the LiteLLM tab row
  keeps its scroller and gains an edge fade hint) and D9. *As built in 2a
  (agent decisions):* an entity cell is capped and truncated with the full
  value in its `title`; action and budget cells stay on one line; the table
  scrolls in its own wrapper; every action keeps its accessible name (no
  row menu), so no test that finds a button by name changes.
- **RV-D7 — a table row is one row** *(agent decision from the user's
  report; it applies the existing *Responsive Tables* table spec, which
  already asks for inline icon actions, to the tables that do not follow
  it)*. From `md` up:
  - the entity cell (the person, the team, the key) may hold a primary
    line and **one** muted second line; a state such as "Not signed in
    yet" is a badge on the primary line, not a third line;
  - every other cell is one line: a date, an amount, a role, a budget
    with its bar beside or under the amount within the two-line height;
  - row actions never wrap: icon buttons with a tooltip that names the
    action, destructive last and separated, 32px with a fine pointer at
    `md` and up and 44px on coarse pointers; with more than three
    actions the rest go into one row menu;
  - a table too wide for its panel scrolls inside its own wrapper, with
    the entity column first; no column is hidden to make it fit.
  Below `md` the row is a card (as today): the entity as its title, the
  values as label and value pairs in one column at 375 and two from
  480, the actions in one row at the bottom as 44px buttons.
  It holds for every table of the team, user and LiteLLM pages; the
  member list of the Team page is the first one checked.
  *Agent decision, 2026-12-03 (unit RV1, part 2a)* [reason: the row menu
  would turn the Team page member list's seven actions into menu items,
  which about forty existing tests and the e2e selectors find as buttons,
  while seven 32px icon buttons fit on one line at 768 and up]: in 2a no
  row menu is added; the actions stay inline icon buttons on one line,
  each with its accessible name, a tooltip and the 32px / 44px targets.
  In a card below `md` whose actions are wider than the card (seven 44px
  buttons at 375), the action row stays one line and scrolls sideways
  inside the card. The row menu for more than three actions is
  revisited with part 2b.
  *Agent decision, 2026-12-08 (unit RV1, part 2b; supersedes "with more
  than three actions the rest go into one row menu" above)* [reason: the
  2a layout meets the user's ask — every member row is one row at 768,
  1024 and 1440, proven in the browser — and a menu would hide actions
  behind a second click and turn tested buttons into menu items with no
  gain in fit]: row actions stay inline icon buttons on one line, however
  many there are, each with its accessible name and tooltip; a table too
  wide for its panel scrolls in its own wrapper, and a card's action row
  scrolls sideways inside the card.

**Tests (RV1).**

| Test | Proves |
|---|---|
| T-RV1 | Each row of `defects.md` has an assertion in `e2e/responsive.spec.ts` that fails before its fix and passes after |
| T-RV2 | No sideways scroll at 375, 768 and 1024 on every detail page, edit page and route tab of the inventory (T-P5R1 extended to them) |
| T-RV3 | On those pages no element is cut off by a hidden overflow outside a table scroller (class 2) |
| T-RV4 | On those pages no two interactive elements overlap (class 3), with each dialog and sheet open |
| T-RV5 | Tab rows and header actions: every item is inside its bar and visible at each width (class 5) |
| T-RV6 | The responsive tests that existed before pass unedited, except the top-bar cases (`header is a single row at …`, `single row, no overflow, aligned border at …`), rewritten 2026-12-08 to the D4 amendment of *Top bar responsiveness* (reason: one row at 768 could only cut the title or cover the sync badge): one row while the title and controls fit, otherwise title (with the sync badge) then controls on two rows; strict one row kept at 1280 and 1440 |
| T-RV7 | Without `E2E_SWEEP` the sweep spec reports as skipped |
| T-RV8 | At 768 and 1024, in every table of the team, user and LiteLLM pages: each body row is at most two text lines high, the row's action buttons share one line, and each has an accessible name; at 375 each card's actions share one line (class 7, RV-D7). Seeded with a member who has a long name, a long address, no sign-in and every action available |
| T-RV9 | (component) each icon action keeps the accessible name its text button had, so no existing test that finds a button by name is edited for a rename |

### Journeys (unit P5J, 2026-12-01)

One journey is one spec that follows a person through several pages. A
behaviour already proven by a lower layer is not asserted again (Rule
60.24a); a journey asserts what only a browser shows.

| Test | Proves |
|---|---|
| T-P5J1 | Sign-in: the gate redirects, a forged session lands on the role's page, sign-out returns to the gate |
| T-P5J2 | Overview loads with every section filled for a seeded table |
| T-P5J3 | Ranking: each tab by click and by keyboard, the URL follows, back restores |
| T-P5J4 | Department → detail → team detail and back, with the date range kept |
| T-P5J5 | Settings: create, edit and deactivate an account as `internal-admin`; the registry shows each step |
| T-P5J6 | A date-range change updates every section of the page and survives navigation |
| T-P5J7 | The unit's coverage table maps each journey to its spec file; no journey is a copy of an existing spec |

Agent decisions (unit P5J, 2026-12-09; Rule 00.3):

- **T-P5J2 has no journey file.** `overview.spec.ts` already loads the
  seeded table through the real `/api/overview` and checks every section
  filled; a journey would repeat it (Rule 60.24a).
- **T-P5J3 "back restores"** means Back steps to the previous tab, and
  coming back to Ranking from another page reopens the last tab with the
  range kept (tab changes push history since unit RTH1, user,
  2026-12-09; P5J had found them replacing it).
- **T-P5J4 path.** The journey goes Department → detail → team detail
  through the teams table's link (added by unit DTL1, 2026-12-09; P5J had
  found it missing and went through *Cost by team*), and returns with the
  breadcrumb and Back, checking the range in each URL and request.
- **T-P5J5 uses a stateful in-test registry** (`page.route`), as
  `settings.spec.ts` does: the journey proves what the page shows at each
  step and focus return after each dialog; the account writes are proven
  by their Route Handler integration tests, and nothing is written to a
  table, so nothing needs restoring.

### Compact workspace close-out (unit P5W, 2026-12-01)

Slice B (B1 and B2) is built. *(Updated 2026-12-08, unit P5W: every
bullet is matched to its code, test or superseding spec line and ticked;
what stays open is CI green on `main`, the before/after screenshots and
the user's in-person validation.)* P5W matches each bullet of *UI refresh — compact
workspace* to the code or to the spec line that superseded it, fixes what
is missing, and ticks the boxes. The user validates the UI in person
before it lands (implementation-phases — Phase 5).

## UX Standards (from UI UX Pro Max)

### Critical (Must Have)

- **Accessibility**: Contrast 4.5:1 minimum, alt text, keyboard navigation, aria-labels, focus rings (2-4px, at least 3:1, kept in forced-colors mode — Interaction & States)
- **Touch targets**: Minimum 44x44px below `md` and on coarse pointers, 8px spacing between targets; on pointer-fine desktop, controls are 32px (above WCAG 2.5.8's 24px) (agent decision, 2026-11-16: compact desktop density without shrinking touch)
- **Loading states**: Skeleton screens for >300ms loads, spinner on async buttons
- **Error feedback**: Clear messages near the problem field, recovery path included

### High Priority

- **Responsive**: Mobile-first, no horizontal scroll, viewport meta tag
- **Typography**: the compact scale in *Typography* (14px dashboard body, 16px inputs on mobile), semantic color tokens (no raw hex in components) (amended 2026-11-16)
- **Navigation**: Bottom nav max 5 items on mobile, predictable back behavior, active state highlighted

### Charts and Data (Dashboard-Specific)

- **Chart type matching**: Trend = line/area, comparison = bar, proportion = donut
- **Accessible colors**: Don't rely on color alone — add patterns/labels
- **Legends**: Always visible, near the chart, clickable to toggle series
- **Tooltips**: On hover (desktop) and tap (mobile) showing exact values
- **Empty states**: "No data yet" with guidance, not blank charts
- **Stacked charts**: Cost trend stacked by model, with legend toggle to show/hide series
- **Number formatting**: Locale-aware, tabular figures, abbreviated for large numbers ($12.5K)
- **Gridlines**: Low-contrast (`rgba(15,23,42,0.06)` on light bg) so they don't compete with data
- **Responsive charts**: Every chart wrapped in Recharts `ResponsiveContainer` + Tailwind container queries

### Animation

- **Duration**: 150-300ms for micro-interactions
- **Easing**: ease-out for entering, ease-in for exiting
- **Reduced motion**: Respect `prefers-reduced-motion`
- **Chart animation**: Entrance animations optional, data readable immediately

## Anti-Patterns to Avoid

- Dark mode as default (light mode primary for this product)
- Emoji as icons (use Lucide SVG icons)
- Placeholder-only form labels
- Gray-on-gray text
- Raw hex values in components (use semantic tokens)
- Horizontal scroll on any viewport
- Animations > 500ms
- Pie charts for > 5 categories (use bar chart instead)
- Color alone to convey meaning (always add icon or text)
- Decorative-only animations (every animation must express cause-effect)
- Rendering huge datasets without pagination
- SSR rendering of chart libraries (use `next/dynamic` with `ssr: false`)
- Global state libraries for read-heavy dashboards (use TanStack Query + nuqs)
- Blocking page loads (use Suspense boundaries per section)
- Treating a missing SyncStatus item (before the Lambda's first run) as an error — show a neutral "No sync has run yet" state
