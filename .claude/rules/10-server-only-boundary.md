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
     and each write route checks its own permission and returns `403`
     before input parsing. Every `/api/*` Route Handler response sets
     `Cache-Control: private, no-store`.
   - Every write Route Handler (`POST`/`PUT`/`PATCH`/`DELETE`) under
     `app/api/`, except Auth.js's `auth/[...nextauth]` handler, returns `403`
     `FORBIDDEN` when the caller lacks the permission for that route, before
     input parsing. The default is the `internal-admin` role (legacy `Admin`
     is an alias outside `APP_ENV=prod`): `withRoute(..., { requireAdmin:
     true })`, enforced by `app/api/__tests__/write-routes.integration.test.ts`.
     A route whose roles differ follows the permission matrix instead
     (`matrixWrite`), still `403` before parsing, and registers in
     `test/route-registry.ts`. A LiteLLM user link write is never
     allowed on the caller's own identity (`403`).
   - Validate query/body with Zod (`400` on failure).
   - Return `{ data: T }` on success, `{ error: { code, message } }` on failure.
   - Use the `DateRangeQuerySchema` 90-day cap on custom ranges.

   Roles for the non-default route families live in the specs, not here
   (Rule 00.4); the unit-by-unit history is in the specs' decision lists.

   | Route family | Where the roles are defined |
   |---|---|
   | Account CRUD, usage-identity and alias links (`PUT /api/identities/[oid]/links`), LiteLLM connection writes, LiteLLM team creation | Access Control — *Permission matrix* (Configuration; `internal-admin` only); LiteLLM — *Allowlist → Writes* |
   | App team create, edit, delete; new department on create or edit | Access Control — *Permission matrix*, *Created app teams*, *Name a new department*, *Edit a created team*, *Delete a created team* |
   | Team members, pending invites and their accept, scopes | Access Control — *Permission matrix*, *Accept a pending invite* |
   | LiteLLM toggles, team links, user links, create-and-link, user sync, pending links | Access Control — *Permission matrix*, *LiteLLM user links*, *LiteLLM user sync*; LiteLLM — LD24 |
   | LiteLLM team writes (members, keys, budgets, limits, models) | LiteLLM — *Allowlist → Writes* (LD26) |
   | Budget reset requests, notifications, LiteLLM-id resets | Access Control — *Permission matrix* (*Budget reset requests*, *Reset by LiteLLM ids*); LiteLLM — LD39 |
   | Key requests (request, approve, reject, reveal), monthly statement | Access Control — *Permission matrix*; LiteLLM — *Key requests (L7)*, *Monthly statement (L8)* |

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
