# Rule 10 — Server-only data boundary

DynamoDB and the AWS SDK are accessed **only** from server code. AWS
credentials must never reach the browser.

## Where things live

| Concern | Location | Notes |
|---|---|---|
| Data access functions | `apps/dashboard/lib/data/**` | Must `import "server-only"` at the top |
| DynamoDB client | `apps/dashboard/lib/dynamodb.ts` | Server only |
| LiteLLM gateway (from LiteLLM unit L1) | `apps/dashboard/lib/litellm/**` | Must `import "server-only"`; the only code that calls LiteLLM — one typed function per allowlisted operation (LiteLLM spec — *Allowlist*) |
| Route Handlers (the only HTTP backend) | `apps/dashboard/app/api/**` | Check the Auth.js session (and the `internal-admin` role on account writes; legacy `Admin` is an alias outside `APP_ENV=prod`), validate input with Zod, query DynamoDB, return the standard shape |
| Table setup + seeds | repo-root `scripts/` | Run via `pnpm db:create-table` / `pnpm db:seed` (`:empty` / `:large` / `:ranking`) |
| Shared schemas + model normalization (+ pure, dependency-free utilities used by ≥2 workspaces) | `packages/shared` (`@llm-usage-lens/shared`) | Imported by both `apps/dashboard` and `apps/collector` |

## Rules

1. **Client Components never import `apps/dashboard/lib/data/**` or
   `@aws-sdk/*`.** They receive data as props from Server Components or fetch
   from same-origin Route Handlers.
2. **Every data-access file starts with `import "server-only";`** — and so
   does every file under `apps/dashboard/lib/litellm/**`. Client Components
   never import `lib/litellm/**`, and the browser never calls LiteLLM; the
   LiteLLM service key is read only there (Rule 50.6).
3. **Route Handlers are the only HTTP-reachable backend.** They must:
   - Check the Auth.js session and return `401` if unauthenticated. The
     one exception is `GET /api/health` (no session, no data; Platform spec).
   - From Phase 4R, call the policy module (`resolveScope`/`can` in
     `lib/auth/`) after the session check: reads return only in-scope rows,
     an out-of-scope detail returns the same `404` body as a missing one,
     and each write route checks its own permission (Access Control spec —
     *Permission matrix*) and returns `403` before input parsing. Every
     `/api/*` Route Handler response sets `Cache-Control: private, no-store`.
   - Every write Route Handler (`POST`/`PUT`/`PATCH`/`DELETE`) under
     `app/api/`, except Auth.js's `auth/[...nextauth]` handler — today
     `POST /api/accounts` and `PATCH`/`DELETE /api/accounts/[id]` — returns
     `403` `FORBIDDEN` when the session lacks the `internal-admin` role (legacy
     `Admin` alias outside `APP_ENV=prod`), before input parsing
     (`withRoute(..., { requireAdmin: true })`; enforced by
     `app/api/__tests__/write-routes.integration.test.ts`). Exceptions follow the
     Access Control permission matrix instead, still `403` before
     parsing (`matrixWrite`, registered in `test/route-registry.ts`): the
     4R.4 team-scoped access writes, and the LiteLLM team writes of L4
     (members, keys, team budget, limits and models: Lead in scope,
     `internal-org-admin`, `internal-admin`; LiteLLM spec — *Allowlist →
     Writes*, LD26; amended 2026-11-16). `PUT /api/litellm/toggles` and the
     team-links writes accept `internal-admin` or `internal-org-admin`
     (user, 2026-11-16; LD24). The LiteLLM connection writes and LiteLLM
     team creation stay `internal-admin` only. App team creation
     (`POST /api/teams`) and the LiteLLM user link writes
     (`PUT`/`DELETE /api/identities/[oid]/litellm-link`, and
     `POST /api/litellm/users`, create and link on OSS and only when SSO is not
     enabled (user, 2026-11-18)) accept
     `internal-admin` or `internal-org-admin`; a link write on the caller's
     own identity is `403`; the usage-identity and alias writes
     (`PUT /api/identities/[oid]/links`) stay `internal-admin` only (user,
     2026-11-17; management improvements D6, D16; Access Control —
     *Created app teams*, *LiteLLM user links*). Unit M4 (2026-11-18,
     Access Control — *Permission matrix*, budget reset requests): `POST
     /api/budget-reset-requests` is open to a **member** of a linked team
     for their own member budget (no member team → `403` before parsing);
     `POST /api/notifications/read` is open to every signed-in role for the
     **owner**'s own notifications only (keys built from the session
     `oid`); approve and deny reuse the reset routes' `member` matrix write,
     never the requester. Unit INV1 (user, 2026-11-18; Access Control —
     *Accept a pending invite*): `POST
     /api/teams/[id]/members/pending/[key]/accept` follows the add-member
     row (`matrixWrite` `member`: a Lead in scope, `internal-org-admin`,
     `internal-admin`); never on one's own invite (`403`). Unit RS2 (user, 2026-11-19; LiteLLM LD39):
     the three LiteLLM-id reset routes (`POST
     /api/litellm/users/[litellmUserId]/reset-spend` and `POST
     /api/litellm/proxy-teams/[litellmTeamId]/members/[litellmUserId]/reset-spend`
     and `/reset-budget`) follow the matrix (`matrixWrite`: a Lead in scope,
     `internal-org-admin`, `internal-admin`; `403` before parsing); the
     user-level reset by a Lead only for a member of a team in their scope,
     otherwise `404`; the auditor resets nothing. Unit TP1 (user, 2026-11-25; Access Control — *Edit a created
     team*): `PATCH /api/teams/[id]` accepts `internal-admin` or
     `internal-org-admin` (`matrixWrite`), `403` before parsing; created
     teams only. Unit TD1 (user, 2026-11-27): `DELETE /api/teams/[id]`
     accepts `internal-admin` or `internal-org-admin` (`matrixWrite`), `403`
     before parsing; created, empty teams only (Access Control — *Delete a
     created team*). Unit DP1 (user,
     2026-12-02): `POST /api/teams` and `PATCH /api/teams/[id]` may name a new
     department, for the same roles (`internal-admin`, `internal-org-admin`;
     `matrixWrite`, `403` before parsing); Add account stays `internal-admin`
     only; Access Control — *Created app teams*, DP-D5. Unit SYNC1 (user,
     2026-11-18; Access Control — *LiteLLM user sync*): `POST
     /api/identities/litellm-sync` and `DELETE /api/identities/pending-links`
     accept `internal-admin` or `internal-org-admin` (`403` before parsing,
     one `denied` record; registered in `test/route-registry.ts`); the two
     `GET`s are read-only (the pending list also for `internal-auditor`),
     and the sync never writes to LiteLLM.
     Unit L7 (2026-12-01; LiteLLM — *Key requests (L7)*): `POST
     /api/litellm/key-requests` is open to a member of a linked team for a key
     of their own (no member team → `403` before parsing); approve and reject
     follow `generateMemberKey`'s matrix write and are never the requester's;
     `POST /api/litellm/key-requests/[id]/reveal` is the requester's only.
   - Validate query/body with Zod (`400` on failure).
   - Return `{ data: T }` on success, `{ error: { code, message } }` on failure.
   - Use the `DateRangeQuerySchema` 90-day cap on custom ranges.
4. **Response shape is mandatory and Zod-validated on both ends.** Do not
   invent ad-hoc shapes (no bare arrays, no `{ result: ... }`, no top-level
   error strings).
5. **No AWS SDK imports outside `apps/dashboard/app/api/**`,
   `apps/dashboard/lib/data/**`, `apps/dashboard/lib/dynamodb.ts`,
   `apps/collector/**`, or repo-root `scripts/**`** (DynamoDB-Local-only dev
   tooling that refuses non-local endpoints and is never imported by app
   code). In particular, no AWS SDK import in any `"use client"` module or in a Server Component's client subtree. If you
   find one, treat it as a security bug.

See `docs/specs/2026-05-15-system-architecture.md`
("Authentication & Access") and `docs/specs/2026-05-15-data-model.md`
("API Routes").
