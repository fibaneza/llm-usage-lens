# System Architecture Spec

**Status:** Draft
**Date:** 2026-05-15
**Scope:** AWS serverless architecture for Bedrock cost and usage data collection

---

## Overview

A serverless data pipeline that collects AWS Bedrock usage metrics and cost data across an organization with multiple AWS accounts, aggregates it hourly, and stores it in DynamoDB for consumption by a Next.js dashboard.

The collector runs in a dedicated **observability account** and reaches member accounts without per-account role assumption — CloudWatch metrics arrive via CloudWatch cross-account observability, and Bedrock API activity arrives via an organization-wide CloudTrail event data store.

## Organizational Hierarchy

```
Organization (access is role-based and scope-limited — Access Control spec)
  └── Department (logical grouping, stored in DynamoDB account registry)
        └── Team (= 1 AWS member account)
              ├── Services (via tagged application inference profiles)
              └── Users   (IAM Identity Center SSO username from CloudTrail)
```

- A department contains **one or more teams**. Each team owns **exactly one** AWS member account. *Amended 2026-11-17 (management improvements D5, agent decision; D6 user): a **created app team** has no AWS account and therefore no Bedrock cost; it exists for membership, its lead and its LiteLLM spend ([Data Model](2026-05-15-data-model.md) — *Entity: AppTeam*; [App Teams spec](2026-11-17-app-teams.md) — *Teams without an AWS account*). Every AWS account still maps to exactly one registry team.*
- An AWS account therefore maps to exactly one team and exactly one department. This mapping lives in the DynamoDB account registry — department and team are always derivable from the account ID.
- Service-level attribution uses **application inference profiles**: a team creates one inference profile per service, tagged `service=<name>`. Calls routed through a profile are attributable to that service in CloudTrail Lake (the v1 source for `byService` in DynamoDB). Cost Explorer cost allocation tags are **not** used for dashboard service breakdown in v1.
- User-level attribution uses IAM Identity Center SSO usernames extracted from CloudTrail Lake, canonicalised to the lower-cased email after the SSO prefix ([Access Control spec](2026-11-10-access-control.md) — *Canonical usage identity*; the dashboard applies it on read until Phase 6).

## Authentication & Access

- **Dashboard users**: Auth.js (NextAuth v5) with Microsoft Entra ID as the production identity provider (see *Sign-in providers* below). **Role-based, scope-limited access (decided 2026-11-10)** — global `internal-*` roles from Entra app roles, scoped `internal-team-admin`, explicit team membership, SSO group mapping, visibility with inheritance, and an audit log; defined in the [Access Control spec](2026-11-10-access-control.md), which supersedes v1's open read access. Auth.js is the provider abstraction: switching identity providers is a config change in `auth.ts` (and its variables in `env.ts`), not an app change.
- **Sign-in providers (decided 2026-10-29)**: *Amended 2026-11-14 by the [Access Control spec](2026-11-10-access-control.md) — *Pre-SSO mode*, *Password users*: `APP_ENV=prod` may run without Entra while SSO awaits approval, with the master user required (its TOTP code removed 2026-11-27, Access Control D38) and admin-managed password users for everyone else; Entra is enabled later by configuration only.* Entra ID is optional *as a group* — the three `AUTH_MICROSOFT_ENTRA_ID_*` variables are all set or all unset. The issuer must be tenant-specific (`https://login.microsoftonline.com/<tenant GUID>/v2.0`, lowercase as Entra publishes it, since Auth.js compares the issuer exactly); the multi-tenant `common`, `organizations` and `consumers` issuers fail env validation, because an app role grants writes, and `auth.ts` repeats the issuer check at runtime with the other provider checks. Outside production a **dev-only local login** may be enabled with an explicit `AUTH_DEV_LOGIN=true` flag (only the value `"true"` enables it): an Auth.js Credentials provider that signs in a local identity without a password, for working without an Entra tenant. The sign-in page lists only the configured providers. **Fail closed:** with no provider configured, env validation fails in every environment. When `NODE_ENV === "production"`, at least one production provider (Entra ID or, from Phase 4R.1, the master user; Entra ID is always required with `APP_ENV=prod`) must be configured and `AUTH_DEV_LOGIN` must be unset (any non-empty value is rejected; an empty string counts as unset), otherwise env validation fails; `auth.ts` repeats the check at runtime so a skipped validation (`SKIP_ENV_VALIDATION`) never opens access — every sign-in and session request fails instead. Only `next build` skips the runtime check, and it never enables the dev login in production. Because `env.ts` owns these checks, switching providers changes `env.ts` alongside `auth.ts`. A production password login (Auth.js Credentials against a user store) is adopted only through an amendment to this section. **Amendment (2026-11-10):** the one adopted password login is the break-glass **master user** — a single username/password identity that is always `internal-admin`, with an Argon2id hash in SSM, ~~TOTP in production~~ (removed 2026-11-27, Access Control D38: user name and password alone), lockout and a 1-hour session ([Access Control spec](2026-11-10-access-control.md) — *Sign-in methods*). Local users for the dev-only login are in the same section, and from Phase 4R the dev-only login is rejected when Entra ID is configured (it no longer runs alongside it). Email magic links are not adopted.
- **Account-mutation role (decided 2026-10-29; amended 2026-11-10)**: *Amended by the [Access Control spec](2026-11-10-access-control.md): reads are scope-limited, the role value `Admin` becomes `internal-admin` (accepted as a legacy alias until enforcement), and session caps are 8 h / 4 h for global admin roles / 1 h for the master user. The 403-before-parsing order, the structural write-route test and the sign-in-time cap mechanics below still apply.* Originally: reading stays open to every authenticated member. Creating, editing and deactivating accounts (`POST /api/accounts`, `PATCH`/`DELETE /api/accounts/[id]`, and any Phase 4.9 Server Action) requires the **`Admin` app role**. With Entra ID this is an Entra *app role* (value `Admin`) defined on the app registration and assigned to users (or, on Entra ID P1/P2, groups) on its enterprise application; Entra emits it in the ID token's `roles` claim, which `auth.ts` Zod-parses (a missing or non-array claim means no roles; non-string entries are dropped) and copies into the JWT and `session.user.roles`. App roles are used rather than group claims because they need no group-ID mapping and are not subject to the group-overage limit. The dev-only local login signs in with `["Admin"]` so Settings can be exercised locally. Every write Route Handler (`POST`/`PUT`/`PATCH`/`DELETE`) under `/api`, except Auth.js's own `/api/auth/[...nextauth]` handler, requires `Admin` — today these are the account routes — and a structural test enumerates them so a new write route cannot ship ungated. A write route checks the role **after the session check and before input parsing or any DynamoDB call**, so a signed-in non-admin always gets `403 FORBIDDEN` (never `400`/`404`). Roles are read at sign-in, so removing `Admin` in Entra takes effect at the next sign-in. To bound that delay, a session ends **8 hours after sign-in regardless of activity**: the `jwt` callback records the sign-in time in the token and rejects the token once it is older than 8 hours, when it has no valid sign-in time (so sessions issued before this change end at deploy), or when its sign-in time is more than 60 seconds in the future (clock-skew allowance); Auth.js re-issues the JWT on every request, so `maxAge` alone is only an idle timeout (it is also 8 hours). Roles and the sign-in time change only at sign-in: the `jwt` callback never merges the `session` payload of an `update`. `auth.ts` maps the claim; the role name and the check live in `apps/dashboard/lib/auth/` (Rule 50.3).
- **Next.js API routes**: Auth.js in the Next.js proxy (`proxy.ts`) protects both `/dashboard/*` and `/api/*`, except `/api/health`, which the proxy matcher excludes (Platform spec — *Runtime*). Route Handlers additionally check the session to reject unauthenticated requests; every write route except Auth.js's own `/api/auth/[...nextauth]` handler (today the account routes) also checks the `Admin` role (`403`; see *Account-mutation role*).
- **AWS account users**: AWS access (including Bedrock) is via IAM Identity Center — existing, unchanged, and separate from dashboard login. Bedrock access is **permission-gated** — a user can invoke Bedrock only if their permission set grants Bedrock permissions. Not every team member has access by default. Consequently the dashboard shows only users who have actually invoked Bedrock; CloudTrail records real invocations, so users with no usage never appear.
- **Lambda collector**: Dedicated IAM service role in the observability account, completely separate from SSO user roles.

## LiteLLM Integration

*Added 2026-11-10 (unit L0); the [LiteLLM spec](2026-11-10-litellm.md) is authoritative.*

- **What:** the dashboard administers an **existing** LiteLLM proxy (teams, team members, users, keys, budgets, rate limits) and reads LiteLLM-reported spend. LiteLLM is never deployed, configured globally or hosted here (Platform spec — *Assumed to exist*).
- **Boundary:** only `apps/dashboard/lib/litellm/**` (`server-only`) and Route Handlers call LiteLLM, through a deny-by-default allowlist of typed operations with Zod-built bodies; the browser never talks to LiteLLM (Rule 10).
- **Credential:** a scoped **service key** (a key owned by a dedicated service user, limited by `allowed_routes` to exactly the allowlist), never the master key. It lives in the hand-managed SSM `SecureString` `/llm-usage-lens/<env>/litellm/service-key` (project CMK) and reaches the container only through the task definition's `secrets` at task start (the execution role reads it); application code never calls SSM, and the value never appears in responses, logs, telemetry, DynamoDB or the audit log. Rotation: [LiteLLM runbook](../guides/litellm-admin.md).
- **Connection:** an Admin-set `https` base URL that must match the deploy-time `LITELLM_ALLOWED_HOSTS` (prevents SSRF and key exfiltration); reached over the existing internal network.
- **Edition:** `oss` in `dev`, `enterprise` in `prod`, derived from `APP_ENV`; Enterprise-only operations are gated.
- **Cost provenance:** LiteLLM spend is LiteLLM's own price calculation, labelled "LiteLLM-reported" and never presented as Cost Explorer cost; combined totals exclude the gateway principals' Bedrock usage so LiteLLM-to-Bedrock traffic counts once.

## Configuration file

*Added 2026-11-17 (unit CFG; implementation-phases — *CFG — app config file*). The user asked on 2026-11-16: "configurate the app from a config.yaml, the configuration from this file is top priority over database configuration as litellm does. The file is loaded at startup and include in the docker", and clarified: "The plan of this config.yaml is not replacing .env although some config from .env can be moved. This config.yaml is to configuate default values as, guardrails, team permissions, and other org configs."*

This section lives here rather than in the [Platform spec](2026-11-10-platform.md) because the file is application configuration read the same way in every environment — `pnpm dev`, Vitest, Playwright and the ECS task — while the Platform spec owns only the AWS hosting; it records just the image contents (*Runtime*).

- **What it is:** one YAML file, `apps/dashboard/config/config.yaml`, checked in, that holds the organisation's non-secret, non-authorization operational settings. It is the baseline an operator ships with the image. It does **not** replace `env.ts` / `.env`: secrets and deployment wiring stay environment variables (Rule 50.2).
- **Precedence (complete):** `config.yaml` > database (Settings UI) > environment variable (only for a value that moved, below) > built-in default. A setting the file does not mention behaves exactly as before the file existed.
- **Loading:** `apps/dashboard/lib/config/app-config.ts` (`import "server-only"`) reads the file once when the server process first loads it, validates it, freezes it and exports typed accessors plus `isFileSet(keyPath)`. No hot reload: a change needs a rebuild or restart. An optional `APP_CONFIG_FILE` variable (`env.ts`) names another path, for a mounted file; unset means the baked-in file. A missing baked-in file is an empty configuration; a missing or unreadable file named by `APP_CONFIG_FILE` stops the start.
- **Validation:** one strict Zod schema, `AppConfigSchema` in `packages/shared` (unknown keys fail). The parser is the `yaml` package in YAML 1.2 core schema with safe settings only: no custom tags, no merge keys, no anchors or aliases, duplicate keys are an error, and a 64 KiB size cap checked before parsing. An invalid file, an oversize file, a secret-shaped key (a key segment containing `secret`, `password`, `passwd`, `token`, `credential`, `apikey`/`api_key`, `privatekey`/`private_key`, or equal to `key`; allowlisted LiteLLM operation names such as `deleteKey` are exempt because the schema checks them against the allowlist) or an authorization key stops the start with a message that names the key path and never echoes a value (Rule 50.6, Rule 60.19).
- **v1 keys** (from the unit CFG inventory; every key is optional):

  | Key | Values | Overrides | Stored in DynamoDB? |
  |---|---|---|---|
  | `litellm.operations.<operation>.enabled` | `false` only; `<operation>` from the allowlist | the saved `OperationToggles` item and LD10 ([LiteLLM spec](2026-11-10-litellm.md) — *Guardrail configuration*, LD19) | yes — the one locked setting |
  | `display.defaultDateRange` | `7d` \| `30d` \| `90d` (default `30d`) | the code default in `lib/date-range.ts`; applies when the URL carries no range; the 90-day cap is unchanged | no |
  | `display.orgName` | non-empty string (default `Organization`). **Accepted and ignored since unit FX2 (2026-11-26):** the name is shown nowhere; a file that sets it still loads (agent decision D-F-13: refusing a deployed file is a production matter) | `NEXT_PUBLIC_ORG_NAME` (deprecated fallback, below) | no |
  | `data.retention.dailyRollupDays` | integer 30–3650 (default 365) | the Data Model default (*TTL and Data Retention*) | no |

  The dashboard writes no rollups, so in v1 `data.retention.dailyRollupDays` is the declared retention shown on Settings → *Sync and data* with its source; the Phase 6 collector applies it (its amendment wires the value to the collector deploy).
- **The checked-in file (no behaviour change on merge):** it carries exactly what `config/litellm-gateway.json` carried (`resetMemberSpend` and `deleteKey` set to `enabled: false`) under `litellm.operations`; every other key is present only as a comment that documents it. The JSON file and its import are removed in the same commit; `lib/litellm/gateway-config.ts` keeps `loadGatewayConfig()` and reads the `litellm.operations` branch from the new loader.
- **Locked settings:** where the file sets a value that the database also stores (in v1 only the LiteLLM operation toggles), the Settings UI shows the effective value with a "Set in config.yaml" source badge and its controls disabled (the existing `ui` \| `file` \| `spec` source model, where `file` now means locked), and the server refuses a write to it with `409` `CONFIG_FILE_LOCKED` in the standard error shape — after the session and permission checks (`401`, `403`) and input validation (`400`), before any DynamoDB write — with one `denied` audit record. The stored value is left untouched, so removing the key from the file restores it. Settings that have no stored value (the `display.*` and `data.*` keys) need no lock.
- **Moved environment values:** `NEXT_PUBLIC_ORG_NAME` moves to `display.orgName`: file > variable > default (**accepted and ignored since unit FX2, 2026-11-26:** the name is shown nowhere; a deployment that sets it still starts; D-F-13), with the variable marked deprecated in `env.ts` and `.env.example` and kept working for one release. ~~The server passes the value to the top bar as a prop.~~ *Superseded 2026-11-26 (unit FX2): nothing passes or shows it.* No other variable moves (unit CFG inventory): secrets, the identity-provider settings, `APP_ENV`, `AUTH_ACCESS_MODE`, the dev-login switch, `LITELLM_ALLOWED_HOSTS`, URLs and AWS/telemetry wiring stay in `env.ts`, validated at startup.
- **Never in the file:** secrets and key material (`AUTH_SECRET`, the OAuth client secret, `LITELLM_SERVICE_KEY`, the master password hash, TOTP secrets, the KMS key id; `AUTH_MASTER_TOTP_SECRET` and `TOTP_KMS_KEY_ID` are accepted and ignored since 2026-11-27, Access Control D38, and not required in any environment); AWS account IDs other than the documented placeholders (Rule 50.9); anything that selects the identity provider or enables dev login; and any authorization assignment — roles, role grants, admin scopes, affiliations, identity links, group mappings, password users, the master user. Those stay in `env.ts` (fail closed) or in the database (audited, read per request; Access Control — *Enforcement*).
- **Observability:** at startup the loader emits the list of file-set key paths (names only, never values) through OpenTelemetry.
- **Threats:** Access Control spec — *Threat model* T35–T39.

**Decisions (unit CFG):**

| # | Decision | By, reason |
|---|---|---|
| D1 | The file's value wins over the database value for the same setting | User, 2026-11-16 |
| D2 | The file is loaded once at startup | User, 2026-11-16 |
| D3 | The file ships inside the Docker image | User, 2026-11-16 |
| Q1 | "narrow-only stays (LD19). The file may only switch operations off; 'the file wins' means the UI cannot re-enable what the file switched off." | User-delegated decision, 2026-11-16, via the coordinator |
| Q2 | "no authorization assignments in the file. Roles, grants, admin scopes, affiliations, identity links, group mappings, password users and the master user stay in the database, audited, read per request. The file may hold policy and visibility defaults, never who holds a role, never grants a global role." | User-delegated decision, 2026-11-16, via the coordinator |
| Q3 | "v1 = non-secret, non-authorization operational settings only: the LiteLLM gateway config and operation defaults, data retention, the default date range and display options. Secrets stay in SSM/env; dev login and auth providers stay env, validated at startup." | User-delegated decision, 2026-11-16, via the coordinator. **Q3 narrows v1 below the prompt's recommendation:** team permission policy, visibility defaults, the LiteLLM connection base URL, the allowed LiteLLM hosts and session-lifetime values are **out of v1** (none falls in the Q3 list); Q2 leaves policy and visibility defaults open for a later amendment |
| A1 | Precedence `config.yaml` > database > built-in default; an unmentioned setting behaves as today | Agent, 2026-11-17: the user's "top priority over database configuration as litellm does", completed so nothing changes silently |
| A2 | YAML 1.2 via the `yaml` package; safe parsing (no custom tags, merge keys or aliases; duplicate keys error; size cap) | Agent, 2026-11-17: the user named YAML; `yaml` is the maintained, typed, YAML 1.2 parser with option-level control of each risk (T38) |
| A3 | `apps/dashboard/config/config.yaml`, checked in; optional `APP_CONFIG_FILE` for a mounted file | Agent, 2026-11-17: next to the existing config file; a path variable is the usual container override without a rebuild |
| A4 | One strict `AppConfigSchema` in `packages/shared`; invalid file, unreadable override, secret-shaped or authorization key stops the start; the message names the key path, never the value | Agent, 2026-11-17: fail fast (Rule 60.19), never log secrets (Rule 50.6); shared so scripts and the Phase 6 collector validate the same shape |
| A5 | No behaviour change on merge: the checked-in file sets no key; every key, including the former gateway entries, is a commented example (A16); an empty file is valid | Agent, 2026-11-17: a configuration mechanism should not change what runs; the comments document every key |
| A6 | A file-set setting shows its effective value, a "Set in config.yaml" badge and disabled controls, extending the existing `ui` \| `file` \| `spec` source model | Agent, 2026-11-17: one source model, already on the LiteLLM panel (LiteLLM spec — *Guardrail configuration*) |
| A7 | A write to a file-set setting returns `409 CONFIG_FILE_LOCKED` after `401`/`403`/`400`, before any write, with one `denied` audit; the stored value is untouched | Agent, 2026-11-17: the browser is not a control (T39); `409` is the conflict-with-current-state code; keeping the stored value makes removing the key reversible |
| A8 | `config/litellm-gateway.json` is converted, not kept: its entries move under `litellm.operations` as commented examples (A16), `LiteLLMGatewayConfigSchema` becomes that branch of `AppConfigSchema`, and the JSON file and import are deleted (no fallback reader); `loadGatewayConfig()` keeps its signature | Agent, 2026-11-17, adopting the prompt's recommendation (A8): one configuration file instead of two keeps a single loader, schema and precedence; the former JSON's two entries survive as commented examples (A16) |
| A9 | `pnpm dev`, Vitest and Playwright read the same loader; tests pass a fixture through `APP_CONFIG_FILE`; no hot reload | Agent, 2026-11-17: one code path in every environment; restart semantics follow D2 |
| A10 | A moved `.env` value resolves file > variable > default, the variable deprecated for one release; secrets, identity-provider settings, `APP_ENV`, the dev-login switch and AWS wiring never move. v1 moves only `NEXT_PUBLIC_ORG_NAME` | Agent, 2026-11-17: no deployment breaks on upgrade; the inventory found only the organisation name to be an organisation-level, non-secret, non-wiring value |
| A11 | `display.defaultDateRange` reaches client code as an argument: `lib/date-range.ts` stays client-safe and takes an optional preset that the server resolves and passes down | Agent, 2026-11-17: client modules cannot import the `server-only` loader (Rule 10); a prop keeps one source of truth |
| A12 | A setting shown read-only (retention) carries the same source label as a locked one: "Set in config.yaml" when the file sets it | Agent, 2026-11-17: one source model across panels (A6) |
| A13 | `APP_CONFIG_FILE=""` is treated as unset (the baked-in file) | Agent, 2026-11-17: an empty variable in a task definition or `.env` is a common mistake and must not mean "a file at path ''" |
| A14 | A `PUT /api/litellm/toggles` body that names any file-set operation is refused whole with `409 CONFIG_FILE_LOCKED`; nothing in it is applied | Agent, 2026-11-17: "writes nothing" (A7) and the toggles item's single version make a partial apply surprising and non-atomic |
| A15 | The resolved date-range preset reaches client components through one context provider (`components/providers/DefaultPresetProvider.tsx`, `useDefaultPreset()`), set by the dashboard layout | Agent, 2026-11-17: eleven client call sites resolve the URL range; a provider avoids threading a prop through every page, and without it the file's `display.defaultDateRange` would have no effect (A11) |
| A16 | The checked-in `config.yaml` sets no LiteLLM operation: `deleteKey` and `resetMemberSpend` (the former `litellm-gateway.json` entries) appear only as commented examples, so LD10 stays their default and both remain Settings toggles; a test asserts the shipped file locks nothing LD10 lets an Admin switch | Agent (coordinator review, 2026-11-17): under "the file wins" a shipped `enabled: false` hard-locks the operation everywhere, which would change LD10 and break A5 and the L5 probe; config-as-code ships no behaviour change and the operator opts in by uncommenting |

## Account Layout

| Account | Role |
|---------|------|
| **Management account** | Hosts the organization CloudTrail and a single read-only Cost Explorer role. No workloads. |
| **Observability account** | Dedicated account (a Control Tower *Log Archive* account fits). Hosts the collector Lambda, DynamoDB, EventBridge, the CloudTrail Lake event data store, and is the CloudWatch cross-account observability **monitoring account**. |
| **Member accounts** | One per team. Linked as CloudWatch observability **source accounts**; Bedrock activity captured by the org CloudTrail. **No custom IAM roles deployed.** |

## Region

The collector operates in **`ap-southeast-2` (Sydney) only** (decided 2026-11-10; previously `us-east-1`). The collector stack, DynamoDB table, CloudWatch queries and the CloudTrail Lake event data store all live in `ap-southeast-2`, and Bedrock usage outside it is not collected. Sydney traffic that uses `apac.` / `au.` cross-Region inference profiles is still recorded against the source Region, and model normalization strips the profile prefix (`packages/shared/src/models.ts`). **Exception:** the Cost Explorer API is served only from `us-east-1`, so the Cost Explorer client is configured with `us-east-1` while it reads organization-wide billing; that is an endpoint detail, not a second collection Region. The value lives in one place, `COLLECTOR_REGION` (`packages/shared/src/region.ts`), and `AccountMeta.region` must equal it. Multi-region collection is a documented future enhancement (the account registry's `region` field would become a list and the CloudWatch query would loop regions).

## Data Sources

The Lambda collector merges three AWS data sources per run *(without a
CloudTrail Lake store, unit AS2 reads Bedrock model invocation logs in its
place: *Attribution source without a Lake store*, AS-D2, 2026-12-15)*:

| Source | What it provides | Cross-account method |
|--------|-----------------|----------------------|
| **AWS Cost Explorer** | Cost ($) per account, per model, and per non-model charge category — exact. `GetCostAndUsage` grouped by `LINKED_ACCOUNT` and `USAGE_TYPE`. Each usage type is classified as model token usage, a non-model charge category, or unclassified (see *Cost Explorer `USAGE_TYPE` classification*). Not every usage type encodes a model. | Collector assumes a single read-only role in the management account. |
| **Amazon CloudWatch** | Bedrock metrics: InputTokenCount, OutputTokenCount, Invocations, InvocationLatency per ModelId. | CloudWatch cross-account observability — the monitoring account queries all linked source accounts directly. **No role assumption.** |
| **CloudTrail Lake** | Per-user and per-service Bedrock API calls — SSO username from `userIdentity`, service from the application inference profile in the request, grouped by model. | Org-wide event data store, queried locally in the observability account (CloudTrail delegated administrator). |

### Attribution source without a Lake store (unit AS1, 2026-12-15)

*Agent decisions (Rule 00.3; the user, 2026-12-14: "answer all the
questions yourself", which also covers the "user decision" G2 named for
invocation logs), from the project review's P1 and C4
(`docs/reviews/2026-12-15-project-review.md`). Decided and specified here;
built by unit AS2 (implementation-phases — *Review follow-ups*). Nothing
changes in the Lake path.*

| # | Decision | Reason |
|---|---|---|
| AS-D1 | **CloudTrail Lake stays the attribution source when `eventDataStoreId` is set.** Unchanged: CL4's adapter, CR-D2's one query per range. | It is built, verified against the capture (G1-G4) and organisation-wide by design. |
| AS-D2 | **Without a Lake store, the collector reads Bedrock model invocation logs** from one CloudWatch Logs log group in its own account and region, named by a new optional CDK input `invocationLogGroupName`. One Logs Insights query per range per run (as CR-D2) groups by `accountId`, UTC day, `modelId` and `identity.arn`, and sums `input.inputTokenCount`, `output.outputTokenCount` and the cache token counts when present. `modelId` there is the inference-profile id or ARN the caller sent (the 2026-11-14 user sample), so each row goes through the same profile resolver and `canonicalUsageIdentity` as a Lake row, so `byUser` and `byService` keep one meaning. Neither input set: `cloudtrail-lake-skipped` as today (SC-D7). Both set: Lake wins and the run logs `invocation-logs-ignored` once. | The review's P1: single-account mode (SC1) has no Lake store, so Cost by user, Cost by service and My usage would be empty. Invocation logs need no organisation trail and no Lake charge, and G9 shows they carry the caller and token counts for every call, including the streaming calls CloudTrail logs without tokens (G2). |
| AS-D3 | **Metadata only.** The query selects only the fields in AS-D2; the collector's role gets `logs:StartQuery`, `logs:GetQueryResults` and `logs:StopQuery` on that one log group, never `logs:GetLogEvents` or `FilterLogEvents`. The set-up guide tells the user to turn **off** text, image, embedding and video data delivery in the Bedrock logging configuration where the records stay usable; *to verify at AS2's set-up step:* that a record still carries `identity.arn` and the token counts with data delivery off. If it does not, the guide says so and the log group gets a short retention (7 days). | Invocation logs can hold prompts and responses (G9 removed them only in the capture). The dashboard needs none of that; the privacy wording itself stays the user's (Decision policy). |
| AS-D4 | **Cache tokens are stored, not yet priced.** When a record carries cache read or write token counts, AS2 stores them per model as `cacheReadTokens` / `cacheWriteTokens` on the rollup's model entry (optional, absent when zero); pricing them is a later price-table change. | Keeps the data while the price table has no cache rows; adding optional fields is backward compatible with the Zod schemas (a `packages/shared` schema change, reviewed in AS2). |
| AS-D5 | **Member-account application profiles (review C4) resolve from the organisation trail** in Lake mode: AS2 adds `CreateInferenceProfile` and `TagResource` events for `bedrock.amazonaws.com` to the same Lake query window (plus a 90-day look-back query once a day) and builds the profile map from them before falling back to `ListInferenceProfiles`. In invocation-log mode the deploy is single-account, so the collector's own `ListInferenceProfiles` already sees every profile. No per-member read role. | One more role in every member account is a set-up step per account; the trail already holds the events. |

### Alternative usage source: OpenTelemetry (optional, post-v1)

The three sources above are AWS's own metering of Bedrock and require **no
cooperation** from the applications that call Bedrock. An organization that
instruments its Bedrock-calling applications with OpenTelemetry can use that
telemetry as an **alternative source for tokens and attribution** — but not
for cost.

- **OpenTelemetry provides tokens and attribution only — never cost.** Cost
  Explorer remains the authoritative cost source in every configuration.
  OTel-sourced rollups still derive cost from Cost Explorer (and from the
  effective-dated price table for today, per *Today's cost fallback*).
- **It only sees instrumented callers.** CloudWatch and CloudTrail capture
  every Bedrock call org-wide; OTel sees a call only if the calling
  application emits it. The OTel source is therefore valid only when **every**
  Bedrock caller in the organization is instrumented.
- It is **complementary, not a replacement** — a v1 deployment uses
  CloudWatch + CloudTrail. The OTel source is a documented post-v1 option.

**`UsageProvider` abstraction.** The Phase 6 collector is built around a
`UsageProvider` interface that isolates token/attribution acquisition from the
rest of the pipeline. Given the active account list and a UTC date range, a
provider returns — per account, per canonical model — token and invocation
totals plus the `byUser` and `byService` attribution breakdowns (i.e. exactly
the non-cost half of a `DailyRollup`). The Cost Explorer query, the
three-source merge, and the DynamoDB `BatchWriteItem` write are
provider-agnostic. Two implementations are envisaged:

| Provider | Source | Status |
|---|---|---|
| `CloudWatchCloudTrailProvider` | CloudWatch `GetMetricData` + CloudTrail Lake | v1 default (`USAGE_SOURCE=cloudwatch`) |
| `OtelPrometheusProvider` | PromQL against Prometheus / Grafana Mimir | post-v1 option (`USAGE_SOURCE=otel`) |

Because the provider only swaps the token/attribution half, the `bedrock-usage`
table, the `DailyRollup` schema, the dashboard data-access layer, and every API
route are unchanged by the choice of source.

**Instrumentation contract (OTel path).** For `OtelPrometheusProvider` to fill
`byUser` and `byService`, every Bedrock-calling application must:

- emit the OpenTelemetry GenAI metric `gen_ai.client.token.usage` (a token-count
  histogram) with `gen_ai.system = aws.bedrock` and `gen_ai.request.model` set
  to the raw Bedrock model ID;
- attach attributes carrying organizational context: AWS account ID, team,
  service name, and SSO user ID.

Raw `gen_ai.request.model` values are normalized through the shared model table
(`packages/shared/src/models.ts`) — the same table CloudWatch/CloudTrail IDs
use — so the two source paths never drift. The collector remains a **single
Lambda**: a second Lambda writing the same `DailyRollup` items would clobber
the first.

## Architecture Diagram

```
AWS Organization
│
├── Management Account
│     ├── Organization CloudTrail (org-wide trail → CloudTrail Lake event data store)
│     └── CostExplorerReadRole  ← assumed by the collector (Cost Explorer only)
│
├── Observability Account  (dedicated; e.g. Control Tower Log Archive)
│     ├── CloudTrail Lake — org event data store (CloudTrail delegated administrator)
│     ├── CloudWatch cross-account observability — MONITORING account
│     ├── DynamoDB table: bedrock-usage
│     ├── EventBridge Rule (cron: every 1 hour)
│     └── Lambda: llm-usage-lens-<env>-collector (role llm-usage-lens-<env>-collector)
│           │
│           ├── Cost Explorer (assume CostExplorerReadRole in management account)
│           │     └── GetCostAndUsage
│           │           ├── One query per Bedrock service (amended 2026-12-13, CL4: AWS allows
│           │           │   two GroupBy keys; G5, G7); Filter: SERVICE = one of
│           │           │   [Amazon Bedrock, "* (Amazon Bedrock Edition)"] AND RECORD_TYPE = Usage
│           │           └── GroupBy: [LINKED_ACCOUNT, USAGE_TYPE]
│           │                 → classify usage type → per-account + per-model
│           │                   cost + non-model charges (exact)
│           │
│           ├── CloudTrail Lake (local — org event data store)
│           │     └── StartQuery → poll GetQueryResults (async SQL)
│           │           └── Bedrock calls grouped by account, SSO username,
│           │               inference profile (service), model
│           │
│           ├── CloudWatch GetMetricData (cross-account observability)
│           │     └── Account-scoped queries for all source accounts in one call
│           │           ├── InputTokenCount per ModelId
│           │           ├── OutputTokenCount per ModelId
│           │           ├── Invocations per ModelId
│           │           └── InvocationLatency per ModelId
│           │
│           └── Merge all three → write DailyRollup to DynamoDB (BatchWriteItem)
│                 ├── Today's rollup (tokens exact, cost estimated)
│                 ├── Yesterday's rollup (tokens exact; cost finalized only when Cost Explorer has caught up)
│                 └── Day before yesterday's rollup (refreshed; always finalized) (amended 2026-12-13, CL4)
│
└── Member Accounts (one per team)
      ├── CloudWatch metrics → linked as observability SOURCE accounts
      └── Bedrock API calls → captured by the organization CloudTrail
      (no custom IAM roles deployed)

Next.js App (local dev / future deployment)
  └── Route Handlers → DynamoDB via AWS SDK, protected by Auth.js in the proxy
```

## Lambda Collector Flow

Each hourly run performs these steps:

1. Read the account registry from DynamoDB (all `AccountMeta` items with `active: true`). Only registered accounts receive rollups. Member accounts with Bedrock usage but **no** registry entry are ignored until an admin adds them in Settings. Registry accounts with no data for a day are **skipped** (no empty rollup item). "Data" includes any Cost Explorer Bedrock cost: an account whose only charge that day is idle Provisioned Throughput or model storage still gets a rollup (Data Model spec — *Non-Model Charges*, Rule 5).
2. **Daily cost run only** (the run starting in the 12:00 UTC hour; *Cost Explorer once a day*, CE1, 2026-12-14): assume `CostExplorerReadRole` in the management account and query **Cost Explorer**. Every other hourly run skips this step and reads today only in the steps below:
   - `GetCostAndUsage` for the three UTC days: the day before yesterday, yesterday and today (partial) *(amended 2026-12-13, CL4: the day before yesterday is re-read, see *Measured*)*.
   - One query per Bedrock service, the services read with `GetDimensionValues` on the daily cost run (*Cost Explorer once a day*, CE1, 2026-12-14) (`Amazon Bedrock` and every `* (Amazon Bedrock Edition)`; G5), filtered to `RECORD_TYPE = Usage` (G7). *(amended 2026-12-13, CL4: `GetCostAndUsage` allows at most two `GroupBy` definitions, so `SERVICE` is a per-query filter and the line's service is the query's service.)*
   - Grouped by `LINKED_ACCOUNT` and `USAGE_TYPE`, requesting `UnblendedCost` and `UsageQuantity`.
   - **Classify** each usage type as model token usage (→ canonical model key), a non-model charge category (→ `nonModel[<category>]`), or unknown (→ `nonModel.unclassified`). See *Cost Explorer `USAGE_TYPE` classification*. This yields exact per-account, per-model, and per-category cost.
3. Query **CloudTrail Lake** locally (org-wide event data store):
   - `StartQuery` (SQL), then poll `GetQueryResults` until the query completes (async).
   - Bedrock `InvokeModel`/`InvokeModelWithResponseStream`/`Converse`/`ConverseStream` calls (amended 2026-12-13, CL4: G1) grouped by account, SSO username, application inference profile (→ service), and model ID.
   - Time range: the three UTC days (amended 2026-12-13, CL4).
4. Query **CloudWatch** via cross-account observability:
   - `ListMetrics` with `IncludeLinkedAccounts: true`, then `GetMetricData` with one query per owning account (`OwningAccounts` of the `ListMetrics` answer, set as the query's `AccountId`) covering all linked source accounts — issued from the monitoring account, no role assumption; points are attributed to the owning account, registered accounts only *(amended 2026-12-13, CL4: review B2)*.
   - Per `ModelId` dimension: InputTokenCount, OutputTokenCount, Invocations, InvocationLatency.
   - Time range: the three UTC days (amended 2026-12-13, CL4).
5. Normalize raw Bedrock model IDs to canonical keys (see Data Model spec — Model ID Normalization), then merge all three data sources per account per day (see **Three-source merge rules** below). Per-user and per-service costs are proportional estimates of **model** cost only. `nonModel` entries pass through from Cost Explorer unsplit, and the rollup `cost` is set to Σ model cost + Σ non-model cost. Compute that sum from the **already-stored entry values** (each rounded to 6 decimals), never from a separately rounded total, so the `|Δ| ≤ 1e-6` invariant holds (Data Model spec — *Schema decisions*). Request Cost Explorer **usage records only**: Cost Explorer can return negative amounts (credits, refunds), and the v1 schema is nonnegative. `RECORD_TYPE = Usage` is the filter (G7; amended 2026-12-13, CL4: verified). `nonModel` entries carry `costEstimated` as a boolean in the schema, `false` by convention in v1.
6. Write/overwrite DailyRollup items to DynamoDB using `BatchWriteItem` (25 items/batch), each carrying `date` (`YYYY-MM-DD`, UTC) and validated with `DailyRollupItemSchema` from `packages/shared` before writing (Data Model spec — *`date` attribute*) — yesterday = finalized only when Cost Explorer has caught up (amended 2026-12-13, CL4, see *Measured*), the day before yesterday = finalized, today = estimated (see Today's cost fallback below when Cost Explorer returns zero for today).
7. Update the SyncStatus item (`lastRunAt`, `nextScheduledAt` = next hour boundary, status, counts, errors).

### Two-Day Refresh Strategy

All date bucketing uses **UTC**. "Today" and "yesterday" are UTC calendar days, matching the native time zones of Cost Explorer and CloudWatch. The dashboard labels date ranges as UTC.

Cost Explorer data lags 8-24 hours. The daily cost run refreshes **three** UTC days, and every other hourly run refreshes today only *(amended 2026-12-14, CE1: see *Cost Explorer once a day*; earlier "each Lambda run"; amended 2026-12-13, unit CL4: the day before yesterday is re-read, see "Measured" below; the name of this section is kept)*:

| Target day | Cost data | Token/invocation data | costFinalized flag |
|---|---|---|---|
| Day before yesterday | Complete | Complete (CloudWatch + CloudTrail) | `true` (a day two UTC days old is always finalised) |
| Yesterday | Complete once Cost Explorer has caught up | Complete (CloudWatch + CloudTrail) | `true` only when Cost Explorer has a row for every model with tokens that day, else `false` |
| Today | Partial or zero | Complete up to current hour | `false` |

The dashboard shows a subtle indicator on today's data: "Cost data finalizes within 24h." *(CE1, 2026-12-14, agent decision: the wording is kept. Most days finalise at the next day's 12:00 UTC run, about 12 hours after the day ends; a day whose Cost Explorer rows post later finalises at the following daily run, up to about 36 hours. The indicator is a hint on today's data, not a guarantee, and a longer phrase adds nothing a user can act on.)*

**A finalised day with no Cost Explorer row (proposal, 2026-12-01, CL2
review; built in unit CL4, 2026-12-13).** Cost Explorer can lag up to 24 hours, so at the
first run after midnight "yesterday" may have CloudWatch tokens for a
model but no Cost Explorer row yet. CL2 stores that model as an exact `0`
with `costFinalized: true`, which is wrong until Cost Explorer catches up
and is then never revisited. Proposal: a day is `costFinalized: true` only
when Cost Explorer has a row for every model with tokens that day, or once
the day is two days old; until then the run keeps it `false` and the
model's cost absent with `priceMissing`-style marking. *(amended 2026-12-13,
CL4: built; see *Measured* above, every run refreshes the day before
yesterday.)*

*Measured (unit CL4, 2026-12-13; agent decision to build the proposal):*
the 11 Dec 05:29 UTC calls were in Cost Explorer by 12 Dec 22:59 UTC, and
the 12 Dec 21:44 UTC calls were not there at 13 Dec 00:01 UTC; the 11 Dec
rows were still `Estimated: true` 41 hours later. The captures bound the
lag only (more than 2 hours, under 42 hours); they do not pin it down. So
"8-24 hours" stays the planning figure, and a first run after midnight
cannot assume yesterday's rows have posted. The proposal is built as
written: yesterday is `costFinalized: true` only when Cost Explorer has a
row for every model with tokens that day, or once the day is two UTC days
old, and every run also refreshes the day before yesterday (agent
decision, CL4 red stage: the collector has no read port to ask which
entries are unfinalised, and one more day of reads per run is cheap; so
the window is three UTC days, not two). Reason: the measurement shows the CL2 behaviour
(an exact `0`, finalised, never revisited) would be wrong at the first run
after midnight.

**Cost Explorer once a day (user, 2026-12-14: "Less calls, one per day";
unit CE1).** Only one run a day calls Cost Explorer: the run that starts in
the **12:00 UTC hour** (the *daily cost run*). It reads the three-day window
above with Cost Explorer, CloudWatch and CloudTrail, and applies the
finalised-day rule. Every other hourly run calls no Cost Explorer API and
refreshes **today only**: tokens from CloudWatch and CloudTrail, cost
estimated from the price table (*Today's cost fallback*), `costFinalized:
false`; it never rewrites yesterday or the day before, so their exact cost
from the last daily run stands. *Agent decisions (reason: stateless, no new
key or schema):* the hour is fixed in code, not stored; a failed or skipped
daily run is covered by the next day's, whose three-day window re-reads the
missed days; today's `nonModel` rows written by the daily run are dropped by the next hourly run, which reads no Cost Explorer (`nonModel` is never estimated, Data Model *Today vs. yesterday*), and return as exact when that day is re-read as yesterday. 12:00 UTC gives yesterday
12 hours of Cost Explorer lag (inside the measured 2-42 hours; an unposted
model stays unfinalised and is re-read the next day).

### Per-User and Per-Service Cost Estimation

CloudTrail Lake provides per-user and per-service invocations and token counts (exact). Cost Explorer provides per-account and per-model cost (exact). Per-user and per-service cost are proportional estimates:

```
userCost = (userTokensForModel / cloudWatchModelTokens) × accountModelCost
```

`cloudWatchModelTokens` is the CloudWatch token total for that model on that account-day (see **Three-source merge rules** — do not use CloudTrail sums as the denominator). The same ratio formula applies to per-service cost. All per-user and per-service cost values carry a `costEstimated: true` flag. Only account-level and model-level costs from Cost Explorer are exact.

## IAM Architecture

### Lambda Execution Role (Observability Account)

**Role name:** `llm-usage-lens-<env>-collector` *(amended 2026-12-09, unit CL5;
previously `BedrockCollectorLambdaRole`. Agent decision: a fixed per-environment
name like the dashboard's task role, so `dev` and `prod` can share an account and
the FoundationStack's table resource policy and key policy can match it by ARN
before the CollectorStack exists — Platform spec, *Data isolation*.)*

Permissions (exactly these; asserted by `infra/test/collector-stack.test.ts`,
T-CL28):
- `cloudwatch:GetMetricData`, `cloudwatch:ListMetrics` — cross-account observability queries (the observability account is the monitoring account); neither supports a resource-level permission
- `cloudtrail:StartQuery`, `cloudtrail:GetQueryResults` — local CloudTrail Lake queries, on the one event data store (`eventDataStoreId`); absent when `eventDataStoreId` is unset, and the run then skips the Lake source (Platform — SC-D7)
- `bedrock:ListInferenceProfiles` on `*` (no resource-level permission; added 2026-12-15, unit CR1, CR-D1: the profile resolver calls it), `bedrock:GetInferenceProfile`, `bedrock:ListTagsForResource` on `ap-southeast-2` inference-profile and application-inference-profile ARNs of any account, and `bedrock:GetProvisionedModelThroughput` on `ap-southeast-2` provisioned-model ARNs — profile ARN to model (*Proposed collector amendments*, item 1) and the service tag (*Inference profile tag resolution*); validate the cross-account calls against a sample event in Phase 6
- `sts:AssumeRole` on `arn:aws:iam::{managementAccountId}:role/CostExplorerReadRole` — only when `costExplorerRoleArn` is set; without it, `ce:GetCostAndUsage` and `ce:GetDimensionValues` on `*` instead (the collector's own account scope; unit SC1, user, 2026-12-14; Platform — SC-D6)
- `dynamodb:PutItem`, `dynamodb:BatchWriteItem` on the `bedrock-usage` table, `dynamodb:LeadingKeys` ∈ `ACCT#*`, `SYSTEM`; `dynamodb:GetItem`, `dynamodb:Query` on the table, `dynamodb:LeadingKeys` ∈ `ACCT#*`; `dynamodb:Query` on `index/GSI1` only, `dynamodb:LeadingKeys` ∈ `ACCOUNTS` (the registry read); `dynamodb:GetItem` only on the table, `dynamodb:LeadingKeys` ∈ `SYSTEM` (the migration marker); no `dynamodb:Scan` (unit CL6, T-CL33; *Superseded 2026-12-09:* until CL6 the role held `dynamodb:Scan` on the table for the CL3 registry reader)
- `kms:Decrypt`, `kms:GenerateDataKey` on the CMK that encrypts the table
- `logs:CreateLogStream`, `logs:PutLogEvents` on its own log group `/llm-usage-lens/<env>/collector` — no `logs:CreateLogGroup`, because the stack creates the group (agent decision, CL5)

### Cost Explorer Role (Management Account)

**Role name:** `CostExplorerReadRole`

Permissions:
- `ce:GetCostAndUsage`
- `ce:GetDimensionValues` — the Bedrock service list of step 2 (G5) *(added 2026-12-14, unit SC1: the CL4 adapter calls it on this role; Platform — SC-D2)*

Trust policy:
- Allows the observability account root, narrowed by `aws:PrincipalArn` = `arn:aws:iam::{observabilityAccountId}:role/llm-usage-lens-<env>-collector` (amended 2026-12-09, CL5: a principal condition, so the role can be created before or after the collector role; template committed at `infra/management/cost-explorer-read-role.yaml`, unit SC1, 2026-12-14, Platform — SC-D1; previously a snippet in `docs/guides/aws-infrastructure.md` §5a)

This is the **only** cross-account role assumption in the design — a single hop, independent of the number of member accounts.

### Member Accounts

**No custom IAM roles are deployed to member accounts.** Member accounts participate as CloudWatch observability source accounts and send Bedrock activity to the organization CloudTrail. Both are configured at the organization level.

## Deployment / Setup

| Item | Setup |
|------|-------|
| **CloudWatch cross-account observability** | Observability account configured as the monitoring account. Source links enabled organization-wide via the AWS Organizations integration, so current and future member accounts link automatically. |
| **CloudTrail** | Organization trail in the management account. CloudTrail delegated administrator set to the observability account so the CloudTrail Lake event data store can be queried locally. |
| **`CostExplorerReadRole`** | Single CloudFormation stack in the management account (not a StackSet — one account only). |
| **Application inference profiles** | Teams create one tagged inference profile per service (`service=<name>`). Operational responsibility of each team. |

When a new team account joins the organization, it auto-links for CloudWatch observability and is covered by the org CloudTrail — no per-account deployment step.

## AWS Services Summary

| Service | Role | Account | Runtime/Setup |
|---|---|---|---|
| **AWS Organizations** | Multi-account structure | Management | Existing |
| **IAM Identity Center** | User SSO login (existing, no changes) | Management | Existing |
| **Organization CloudTrail** | Org-wide Bedrock API activity capture | Management | Setup |
| **CloudTrail Lake** | Org event data store, user/service attribution SQL queries | Observability | Runtime |
| **CloudWatch cross-account observability** | Cross-account metric access without role assumption | Observability (monitoring) + members (source) | Setup |
| **Amazon EventBridge** | Hourly cron trigger | Observability | Runtime |
| **AWS Lambda** | `llm-usage-lens-<env>-collector` | Observability | Runtime |
| **AWS Cost Explorer** | Cost data per account and per model | Management (via assumed role) | Runtime |
| **Amazon CloudWatch** | Bedrock metrics (tokens, invocations, latency per model) | Each member (source) | Runtime |
| **Amazon DynamoDB** | Single table: rollups, account registry, sync status | Observability | Runtime |
| **AWS STS** | Single cross-account hop for Cost Explorer | Observability → Management | Runtime |
| **AWS IAM** | Collector role + Cost Explorer role | Observability + Management | Setup |
| **AWS CloudFormation** | `CostExplorerReadRole` stack (plain CFN) | Management | Setup (one-time) |
| **AWS CDK** | `LlmUsageLens-<env>-Collector` stack — Lambda, EventBridge rule, IAM role, log group, alarms (the table is the FoundationStack's) | Observability | User deploy (see Infrastructure as Code; SAM until 2026-12-09) |

## Future / Optional Services

| Service | Use | Status |
|---|---|---|
| **Amazon S3** | Archive `DailyRollup` items past the 365-day TTL; optional Cost & Usage Report / Data Exports delivery | Optional, not in v1 |
| **Amazon Athena** | Ad-hoc analytical queries over archived rollups (DynamoDB → S3 → Athena) | Future |
| **OpenTelemetry / Prometheus** | Alternative token + attribution source via `OtelPrometheusProvider` (see *Alternative usage source: OpenTelemetry*); cost still from Cost Explorer | Optional, post-v1 |

Not used: **Amazon Security Lake** — a security-operations data lake in OCSF format; overkill for a cost/usage dashboard, and CloudTrail Lake is the direct fit. **AWS Control Tower** is contextual governance, not a project dependency — if the organization runs it, the observability account is its existing *Log Archive* account.

## Lambda Configuration

- **Runtime:** Node.js 26.x (`nodejs26.x`) on arm64 *(upgraded 2026-12-30, user: "Update any lambda to node 26.x". Node.js 26 is the Active LTS line, Lambda runs it as a managed runtime with support to April 2029, and `aws-cdk-lib` already has `Runtime.NODEJS_26_X`. The esbuild bundle targets `node26`. Tests and CI still run on the project's Node.js 24 (Rule 40), so a Node 26-only API must not be used until the toolchain moves too. Previously Node.js 24.x, aligned with the dashboard by unit CL5, 2026-12-09; arm64 is the cheaper architecture and the bundle has no native module)*
- **Timeout:** 5 minutes (CloudTrail Lake SQL polling plus CloudWatch and Cost Explorer queries can take 2-3 minutes for large orgs)
- **Memory:** 512 MB (sufficient for in-memory merge of all account data)
- **Concurrency:** Reserved concurrency 1 (single instance, no parallel invocations needed — hourly cron; also the stale-run guard, implementation-phases — CL5)
- **Retries:** none for a failed asynchronous invocation *(agent decision, CL5, 2026-12-09: the next hourly run re-collects today, and the next daily cost run the last three UTC days (amended 2026-12-14, CE1), so a retry adds only Cost Explorer and CloudTrail Lake charges)*
- **Schedule:** an EventBridge rule, `cron(0 * * * ? *)` — every UTC hour, matching `nextScheduledAt` (T-CL16)
- **Alarms:** Lambda `Errors` ≥ 1 in an hour, and the rule's `FailedInvocations` ≥ 1 in an hour, to the dashboard's existing SNS topic (Known Limitation 7). A `partial` run is not an error to Lambda; it shows in `SyncStatus`. *Amended 2026-12-15 (unit CR1, CR-D4):* two more alarms from metric filters on the collector's log group: no `runComplete` with `success` or `partial` in 3 hours (missing data is breaching), and `costRunFailed` ≥ 1 in an hour. An `error` run returns normally, so `Errors` alone never showed it. A manual backfill is an invocation with a `backfill` event (CR-D5); `USAGE_SOURCE` accepts `cloudwatch` only until the post-v1 provider exists (CR-D6)

## Infrastructure as Code

**Dashboard hosting (decided 2026-11-09):** AWS ECS Fargate behind an imported or internal ALB, defined in a CDK app (`infra/`: FoundationStack, DashboardServiceStack; CollectorStack in Phase 6) — see the [Platform spec](2026-11-10-platform.md). The `bedrock-usage` table moves to the CDK FoundationStack when RP lands; the SAM stack below then stops defining it, and moving the collector itself to CDK is a Phase 6 amendment *(done 2026-12-09, unit CL5: the CollectorStack below)*.

Two IaC artifacts, both deployed through the CloudFormation control plane to different accounts *(rewritten 2026-12-09 by unit CL5; implementation-phases — Round 5, D-C-1: the collector moved from SAM to a CDK `CollectorStack`, synthesised only — deploying is the user's action)*:

| Stack | Tool | Account | Resources |
|-------|------|---------|-----------|
| `cost-explorer-read-role` | Plain CloudFormation (YAML) | Management | `CostExplorerReadRole` only — trust policy to the collector role |
| `LlmUsageLens-<env>-Collector` | AWS CDK (`infra/lib/collector-stack.ts`) | Observability (the dashboard's account, Q-56-1) | Lambda function, execution role, log group, EventBridge hourly rule, two failure alarms |

**Why CDK for the collector (D-C-1).** The table, its resource policy, the CMK and the SSM parameters are already CDK in `infra/`, so one IaC tool and one test project (`pnpm test:infra`) cover every stack of the observability account. The stack is built when either collector input (`costExplorerRoleArn`, `eventDataStoreId`) is set or `collectorEnabled` is `true`; each input is optional on its own (Platform spec — *Inputs*, SC-D6 to SC-D8). *(amended 2026-12-14, unit SC1; previously "only when the collector inputs `costExplorerRoleArn` and `eventDataStoreId` are set".)*

**Why plain CFN for `CostExplorerReadRole`.** A single IAM role in a different account, deployed once. Keep it a minimal standalone template, committed at `infra/management/cost-explorer-read-role.yaml`; the account ids are deploy-time parameters, so the file holds none (Rule 50.9). It needs no CDK bootstrap in the management account. *(amended 2026-12-14, unit SC1, Platform — SC-D1; previously "the runbook holds it, because it carries real account ids as parameters".)*

**DynamoDB table ownership.** The production `bedrock-usage` table belongs to the CDK FoundationStack (Platform spec — *Created resources*). The CollectorStack reads its name, ARN and CMK ARN from the FoundationStack's SSM parameters, never from exports, and undeploying the collector leaves the table. `scripts/create-table.ts` is **DynamoDB-Local-only** and never touches AWS.

**Monorepo bundling.** The collector imports `@llm-usage-lens/shared` as a `workspace:*` dependency, which cannot be resolved at Lambda runtime. The CDK `NodejsFunction` bundles `apps/collector/src/lambda.ts` with esbuild at synth (repo-root `esbuild` devDependency), inlining the shared package and the AWS SDK (`externalModules: []`, so the bundle pins the SDK the tests ran against); asserted by `infra/test/collector-bundle.test.ts` (T-CL30).

**Lambda entry.** `apps/collector/src/lambda.ts` calls `loadConfig` (the T-CL19 region guard) before it builds any client, and builds clients through the default credential chain only — no credentials, keys or endpoint. The source adapters are unit CL4; until it lands the entry refuses to run (`src/sources/create-sources.ts`), and the deploy waits for it.

**Credentials.** Deploys use the person's SSO session (`AWS_PROFILE`), or later a GitHub Actions OIDC-assumed role scoped to the CollectorStack — no static AWS keys, consistent with the AWS SDK default credential chain rule.

## Known Limitations

1. **Single region**: Only `ap-southeast-2` (Sydney) Bedrock usage is collected. Usage in other regions is not captured.
2. **Cost Explorer lag**: Cost data is 8-24h behind. Today's cost is estimated from token counts and the Sydney Geo and In-region list prices in effect at each hour (*Price table (effective-dated)*). Yesterday's cost is finalized.
3. **Per-user/per-service cost is approximate**: Calculated proportionally from token usage ratio. Only account-level and model-level cost from Cost Explorer is exact.
4. **Service tagging dependency**: `byService` data quality depends on teams routing calls through tagged **application inference profiles** (`service=<name>`). Usage not routed through a tagged profile falls into the `_untagged` bucket. Billing cost allocation tags in the AWS console do not populate `byService` in v1.
5. **CloudTrail Lake query cost**: CloudTrail Lake charges per query scan. At high Bedrock call volumes, this cost should be monitored. *Invocation-log mode (AS-D2, from AS2):* CloudWatch Logs charges for ingesting the invocation logs and Logs Insights charges per GB scanned; one query per run over at most three days of metadata-only records is small at sandbox volumes, and AS2 records a measured figure here (cost posture: documented where introduced).
6. **Cost Explorer API cost**: Each `GetCostAndUsage` and `GetDimensionValues` call costs $0.01. Cost Explorer is called by the **daily cost run only** (*Cost Explorer once a day*, user 2026-12-14): S `GetCostAndUsage` calls plus one `GetDimensionValues` per day (before pagination), S = Bedrock services (3 in the sandbox: Amazon Bedrock + 2 Edition services), independent of the number of accounts: about 4 calls x 30 x $0.01 = about $1.20/month for the sandbox, a little more with more Claude models. *(amended 2026-12-14, CE1; supersedes the hourly figure of about $29/month, CL4, 2026-12-13.)*
7. **Lambda overrun**: With reserved concurrency of 1 and an hourly trigger, a run exceeding 60 minutes would collide with the next invocation. The 5-minute timeout makes this effectively impossible, but EventBridge invocation failures are surfaced via a CloudWatch alarm.
8. **Bedrock service charges only**: Charges for resources that Bedrock features run on but that bill under other Cost Explorer services are not collected in v1. Examples are OpenSearch Serverless OCUs behind a Knowledge Base vector store, S3 data sources, and Lambda action groups. The dashboard labels totals "Bedrock service charges only" (see *Adjacent services*).
9. **Non-model cost is not attributed to users or services**: `nonModel` charges appear at account, team, and department level only (Data Model spec — *Non-model cost is account-level only*).

---

## Collector Appendices

### Cost Explorer `USAGE_TYPE` classification

**Amendment 2026-10-23.** Not every Bedrock usage type is model token usage. Guardrails, Provisioned Throughput, model storage, Custom Model Import, Knowledge Bases, Flows, Data Automation, and model evaluation each bill under their own usage types. The categories, billing units, and storage rules are in Data Model spec — *Non-Model Charges*.

> **Verified in part (amended 2026-12-13, CL4: G5, G6).** The APS2 prefix, the Nova, Marketplace and Guardrail usage-type rows and the `SERVICE` values are confirmed by the capture (*Ground-truth checks*, Answers G5, G6). The remaining usage-type strings and substrings in this section are **illustrative pattern families**, not confirmed AWS values. Confirm exact `USAGE_TYPE` strings (including region prefixes such as `USE1-`), their `UsageQuantity` units, and the Cost Explorer `SERVICE` dimension value(s) against a real `GetCostAndUsage` response and the AWS pricing page in Phase 6, before the classification table is frozen in `packages/shared`. The `Service = AmazonBedrock` filter value that older text of this spec used is superseded by the G5 list (amended 2026-12-13, CL4).

The classifier is a pure function in `packages/shared`, `classifyUsageType(raw) → { kind: "model", key } | { kind: "nonModel", category } | { kind: "unclassified" }`, driven by an ordered pattern table. It does not return `recurring`; the collector derives that from the category (see Recurring flag below). The signature takes an optional `service` argument (amended 2026-12-13, CL4: G6 shows Marketplace rows are identifiable only from `SERVICE`; was "may gain") — see Third-party model billing below; originally it was to be added only if the Cost Explorer `SERVICE` ground truth shows that some model families are identifiable only from `SERVICE`, not from `USAGE_TYPE` (see Third-party model billing below). In `{ kind: "nonModel", category }`, `category` is any `NonModelCategorySchema` key **except** `unclassified`; an unmatched usage type returns `{ kind: "unclassified" }`, which the collector writes to `nonModel.unclassified`. The classifier first strips a leading region prefix **at most once** with the placeholder regex `^[A-Z]{2,4}[0-9]+-` (e.g. `USE1-`, `EUC1-`, `APS2-`; `APS2-` confirmed by G6, amended 2026-12-13, CL4). The match is case-sensitive and runs before case folding. The prefix must end in a digit because the broader `^[A-Z0-9]+-` would also strip leading acronyms such as `BDA-`, hiding the row 9 marker. It then matches the remainder as a case-insensitive substring unless a row says otherwise, and the **first match wins**:

| Order | Pattern family (illustrative, unverified) | Result |
|---|---|---|
| 1 | Contains a guardrail marker (e.g. `Guardrail`), or a guardrail policy name (e.g. `ContentFilter`, `DeniedTopic`, `SensitiveInformation`, `ContextualGrounding`, `AutomatedReasoning`) | `nonModel.guardrails` |
| 2 | Contains a Custom Model Import marker (e.g. `CustomModelUnit`, `ModelImport`), including Custom Model Import storage | `nonModel.custom-model-import` |
| 3 | Contains a customized-model storage marker (e.g. `CustomModel…Storage`) | `nonModel.custom-model-storage` |
| 4 | Contains a provisioned-throughput marker (e.g. `ProvisionedThroughput`, `ModelUnit`), including commitment-term variants | `nonModel.provisioned-throughput` |
| 5 | Contains a customization/training marker (e.g. `Customization`, `FineTuning`, `Training`) | `nonModel.model-customization` |
| 6 | Contains a Knowledge Base marker (e.g. `KnowledgeBase`, `Retrieve`, `Rerank`) | `nonModel.knowledge-bases` |
| 7 | Contains an Agents marker (e.g. `Agent`, which also covers `AgentCore`) | `nonModel.agents` |
| 8 | Contains a Flows marker (e.g. `Flow`, `NodeTransition`) | `nonModel.flows` |
| 9 | Contains a Data Automation marker: `DataAutomation` as a substring, or `BDA` as a whole token only (bounded by the string start/end, `-`, `_`, or `:`), since a bare `bda` substring also occurs inside unrelated words such as `Lambda` | `nonModel.data-automation` |
| 10 | Contains an evaluation marker (e.g. `Evaluation`, `HumanTask`) | `nonModel.model-evaluation` |
| 11 | Contains a prompt-routing, prompt-optimization, or web-search marker (e.g. `PromptRouting`, `PromptOptimization`, `WebSearch`) | `nonModel.other-features` |
| 12 | Contains a known model family. **Families come from `packages/shared/src/models.ts`** (`claude-opus`, `claude-sonnet`, `claude-haiku`); there is no second family table. The usage-type matcher accepts each family with or without separators and with an optional version, e.g. `ClaudeOpus` / `claude-opus` / `Claude4-Opus` → `claude-opus`, `ClaudeSonnet` / `Claude3-5-Sonnet` / `claude-sonnet` → `claude-sonnet`, `ClaudeHaiku` / `Claude3-5-Haiku` / `claude-haiku` → `claude-haiku`. Includes batch, cache-read/cache-write, cross-Region, and service-tier variants | `models[<key>]` (model cost) |
| 12a | Marketplace token usage (`MP:*TokenCount-Units`) with an `(Amazon Bedrock Edition)` `SERVICE` (G6; amended 2026-12-13, CL4) | `models[<family from SERVICE>]`, else `models.other` |
| 13 | Contains a token-usage marker (e.g. `input-tokens`, `output-tokens`, `InputToken`, `OutputToken`; illustrative and unverified — input and output usage of an unmapped model must classify the same way) but no known model family (also covers `NovaMicro` token usage, G6; amended 2026-12-13, CL4) | `models.other` (raw usage type appended to its `rawModelIds`) |
| 14 | Anything else under the Bedrock service | `nonModel.unclassified` |

Rules:

- **Non-model families are tested before model families.** A Provisioned Throughput or storage usage type can embed a model name. Without this ordering it would be misfiled as that model's token cost (Data Model spec — *Non-Model Charges*, Rule 2).
- **Custom Model Import and custom-model storage are tested before Provisioned Throughput.** Matching is a case-insensitive substring test and the first match wins, so the provisioned-throughput marker `ModelUnit` is a substring of the Custom Model Import marker `CustomModelUnit`. With Provisioned Throughput first, every Custom Model Import charge would be misfiled as Provisioned Throughput.
- **`other` vs. `unclassified`.** A usage type that is recognizably token usage of an unmapped model goes to `models.other`, as today. A usage type the classifier cannot interpret at all goes to `nonModel.unclassified` and is **not** guessed into a model. Both keep the raw string (`rawModelIds` / `rawUsageTypes`).
- **Recurring flag.** The collector derives `recurring` from the category; the classifier does not return it: `true` for `provisioned-throughput`, `custom-model-storage`, and `custom-model-import`. For `knowledge-bases` it is `true` when one of its `rawUsageTypes` contains `Storage` (unverified marker). It is `false` otherwise (Data Model spec — *Charge categories*).
- **Units.** Sum `UsageQuantity` per category. Set `usageUnit` only when every folded usage type reports the same unit; otherwise omit both `usageQuantity` and `usageUnit`, never mixing units.
- **Observability.** Log every usage type that lands in `nonModel.unclassified` or `models.other` to CloudWatch Logs as a structured warning, so operators can extend the table. Log entries carry the usage-type string and account ID only — never env values or credentials (Rule 50.6).
- **Third-party model billing.** Anthropic models bill under Marketplace-style `SERVICE` values (`<Model> (Amazon Bedrock Edition)`), so a `Service = AmazonBedrock` filter would silently drop them. Confirmed by G5 and the filter widened to the G5 list, one query per service (amended 2026-12-13, CL4).

### Adjacent services

Some Bedrock features run on resources that bill under **other** Cost Explorer services:

- OpenSearch Serverless OCUs and storage for a Knowledge Base vector store
- S3 for Knowledge Base data sources and batch inference input/output
- Lambda for Agent action groups
- AgentCore, if it bills under its own service (unverified)

These are not Bedrock usage types, so the classifier never sees them.

- **v1: excluded, and labelled.** The collector queries the Bedrock service only. The dashboard states the scope as "Bedrock service charges only" wherever totals appear (Data Model spec — *Dashboard impact*).
- **Phase 6+ option, behind config.** An optional `ADJACENT_SERVICES` collector setting lists extra Cost Explorer `SERVICE` values to query. Off by default; validated with Zod at startup (Rule 60.19). Without resource-level tags, an account's OpenSearch Serverless spend cannot be attributed to Bedrock, so adjacent charges would need their own top-level rollup field, separate from `nonModel`, and an explicit opt-in. The design is deferred; see [`docs/future-improvements.md`](../future-improvements.md) — *Adjacent-service cost collection*.

### CloudTrail Lake — sample query (illustrative)

Event data store holds org-wide management events. *Settled (amended 2026-12-13, CL4): G1 shows the invocations are management events, no data-event opt-in needed.* Filter Bedrock invocations for the three UTC days, then aggregate in SQL or post-process `GetQueryResults` rows:

```sql
SELECT
  recipientAccountId AS accountId,
  userIdentity.userName AS ssoUsername,
  COALESCE(
    requestParameters.inferenceProfileArn,
    requestParameters.modelId
  ) AS profileOrModel,
  requestParameters.modelId AS modelId,
  COUNT(*) AS invocations
FROM {event_data_store_id}
WHERE eventSource = 'bedrock.amazonaws.com'
  AND eventName IN ('InvokeModel', 'InvokeModelWithResponseStream', 'Converse', 'ConverseStream')
  AND eventTime BETWEEN '{yesterdayStart}' AND '{todayEnd}'
GROUP BY 1, 2, 3, 4
```

**Service name extraction (application code, not SQL):** resolve `inferenceProfileArn` → resource tags (`service=<name>`). If missing, use `_untagged`. Map `modelId` through shared normalization.

**SSO username:** the session part of `userIdentity.arn` (G3; amended 2026-12-13, CL4: verified, replaces the `userName` guess).

**Tokens:** the sample query counts invocations only. Phase 6 must also extract `inputTokenCount` / `outputTokenCount` from event fields (or aggregate from CloudWatch for totals and CloudTrail for attribution splits) — `additionalEventData.inputTokens`/`outputTokens` (G2; amended 2026-12-13, CL4: verified).

### Today's cost fallback

When Cost Explorer returns **zero or no rows** for a model on today's UTC day (common due to 8–24h lag). The trigger is evaluated **per model**, over rows that `classifyUsageType` maps to `{ kind: "model" }` only. `nonModel` rows never suppress it: an idle Provisioned Throughput or storage row that posts for today while token rows still lag does not count as Cost Explorer data for any model.

1. Use **CloudWatch token counts** per model for today (exact).
2. Estimate model cost from **how much** (tokens by type) and **when** (the hour they were used) with the effective-dated **price table** (*Price table (effective-dated)* below, amended 2026-11-14): for each UTC hour, the tokens of each type × the price in effect at that hour, summed over the day.
3. Set `costFinalized: false` and `costEstimated: true` at model and account level for today.
4. When yesterday's CE data arrives, overwrite with exact costs (`costFinalized: true`).

Yesterday's rollup must **never** use token-based pricing if Cost Explorer returned data for that day.

### Price table (effective-dated)

Amended 2026-11-14 (user). List prices change rarely but do change, and the
pricing page records dated changes (read 2026-11-14: "Starting October 7,
2026, cache read pricing for Claude Sonnet 5.5 is reduced by 50% from the
prior rate"). The table therefore keeps every price with the moment it took
effect, and an estimate uses the price in effect when the tokens were used.

- **Source.** The [Amazon Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/),
  tab **"Geo and In-region Cross-region Inference"**, region **Asia Pacific
  (Sydney)** — the collector's only region (Rule 50.7). These rates apply to
  in-region calls (base model ids) and to geographic inference profiles
  (`au.`, `apac.`), which Cost Explorer and CloudWatch record against
  Sydney. The page loads prices dynamically, so the fetched text did not
  contain Sydney Claude prices (checked 2026-11-14): entries are read from
  the rendered page by a person. Whether the AWS Price List files expose the
  same Geo/In-region rates, so a script can produce entries instead, is a
  Phase 6 check. *Answered 2026-12-09 (unit PR1): yes. The
  `AmazonBedrockFoundationModels` offer for `ap-southeast-2` carries the Geo /
  In-region rates as their own usage types (`…_standard-Units`, or
  `…TokenCount-Units` for older models), separate from the Global ones
  (`…_global_…`); Geo / In-region is Global × 1.10 for the Claude 4.5 and
  later models.*
- **Location and shape.** `packages/shared/src/prices/bedrock-ap-southeast-2.ts`,
  an array validated by `BedrockPriceEntrySchema` (Zod), shared by the
  collector and dashboard (Rule 20.5). One entry per base model id and
  effective moment: `modelId` (base id, the profile prefix stripped),
  `effectiveFrom` (UTC ISO timestamp, inclusive), USD per **1M** tokens for
  `input`, and when the model has them `output`, `cacheWrite` and
  `cacheRead`; `section: "geo-and-in-region"`, `region: "ap-southeast-2"`,
  `source` (URL), `recordedAt` (date read) and an optional `note`.
  *Round 5: unit CL2 ships the schema, the lookup and their tests with **no
  production entry** (agent decision, 2026-12-01: an agent never invents a
  price). Until a person adds entries from the pricing page, every
  token-priced model is `priceMissing`. Amended 2026-12-09 (PR1-D1): the three Claude 5.5 entries are committed; every other model stays `priceMissing`. Amended 2026-12-15 (PR1b-D1): Haiku 4.5, Opus 4.6, Sonnet 4.5, Sonnet 4.6 and Nova Micro are added; the user confirmed the numbers (decision card, 2026-12-15).*
- **Append-only history.** A merged entry is never edited or deleted. A price
  change is a **new entry** with a later `effectiveFrom`, so every past
  estimate can be reproduced. Validation fails on duplicate
  `(modelId, effectiveFrom)` pairs, negative prices or an `effectiveFrom`
  not in UTC.
- **Lookup.** For tokens used in hour *h* (the CloudWatch period start,
  UTC), the entry for that model with the greatest `effectiveFrom ≤ h`.
  Cost = Σ over token types of tokens × price ÷ 1,000,000. A change in the
  middle of a day therefore splits that day's estimate at the hour it took
  effect.
- **Gaps are never zero** (Rule 20.12 spirit): a model with no entry in
  effect, or token types without a price (for example cache tokens on an
  entry with no cache prices), gets no estimate — today's model `cost` is
  omitted with `priceMissing: true` until Cost Explorer reports — never `0`.
- **Models in use (user, 2026-11-14):** Anthropic Claude through the `au.`
  geographic profiles, and Amazon Titan, all in Sydney only. Titan
  embedding models bill input tokens only, so their entries carry `input`
  with no `output`; Titan normalises to the `other` canonical key
  (`packages/shared/src/models.ts`) unless a `titan` key is added (a Data
  Model change).
- **Not priced from this table:** Global cross-region inference (`global.`
  profiles), batch, Priority and Flex tiers, Provisioned Throughput and
  every non-model charge. Their today's cost waits for Cost Explorer.
- **Traceability.** A token-priced model entry records the `effectiveFrom`
  values it used (`priceEffectiveFrom`, Data Model spec — *DailyRollup*).
- **Upkeep.** Checked monthly and whenever AWS announces a price change (a
  runbook step in `docs/guides/aws-infrastructure.md`); each update is a
  reviewed PR that adds entries.
- **List-price comparison (dashboard).** For finalised days the dashboard
  can show, next to the billed Cost Explorer cost, the **list-price
  estimate** of the same tokens and the difference between them. A
  difference points to discounts, batch, Global inference, service tiers or
  caching. It is computed on read from the shared table and the stored
  daily tokens with the entry in effect at 00:00 UTC of that day, so it is
  labelled "list-price estimate", never replaces the billed figure and is
  shown to `internal-admin` and `internal-auditor` only. Rollups store input
  and output tokens only, so cache pricing is not part of the comparison.
  The same figure is the Bedrock side of the LiteLLM reconciliation
  ([LiteLLM spec](2026-11-10-litellm.md) — *Cost visualisation and
  provenance*), whose spend comes from LiteLLM's own price map.

- **Entries and their source (unit PR1, 2026-12-01).** The first entries
  are produced by `scripts/generate-bedrock-prices.ts` from a **downloaded
  copy** of the public AWS Price List file for Amazon Bedrock (no
  credentials; the script reads a file path and makes no network call).
  It prints one entry per model in use (the model ids of the capture,
  unit CL4) *(amended 2026-12-09, PR1-D1: the model list comes from PR1-D1, not a capture)* with `source`, `recordedAt` and the `effectiveFrom` the file
  gives. A rate the file does not carry (a Geo or In-region rate, a cache
  rate) is listed as missing, never guessed. **The user confirms every
  number against the pricing page before the entries are committed**
  [money; an agent never invents or vouches for a price]. Entries are
  append-only, as above.

  Decisions (2026-12-09):
  - **PR1-D1 (user).** PR1 runs before CL4, at the user's direction ("Do 1
    to 6", 2026-12-09), so the model list does not come from a capture. The
    user confirmed the prices read from the Price List (decision card,
    2026-12-09) and chose the **Claude 5.5 models** only: Opus 5.5, Sonnet
    5.5 and Haiku 5.5, base ids `anthropic.claude-opus-5-5`,
    `anthropic.claude-sonnet-5-5` and `anthropic.claude-haiku-5-5` (AWS model
    cards, read 2026-12-09; in Sydney they run through the `au.` Geo profile
    only, no In-region). Every other model, Titan included, stays
    `priceMissing` until an entry is added.
  - **PR1-D2 (agent).** `cacheWrite` is the 5-minute cache-write rate. The
    1-hour rate (input × 2, against × 1.25) has no field, and CloudWatch's
    cache-write count does not split by TTL, so 1-hour writes are
    under-estimated until Cost Explorer reports. Reason: the 5-minute TTL is
    the default.
  - **PR1-D3 (agent).** `effectiveFrom` is the On-Demand term's
    `effectiveDate` from the file (2026-11-01T00:00:00Z for every row read
    2026-12-09). It is the offer's term date, not when each price first
    applied; it only matters for re-estimating days before it.
  - **PR1-D4 (agent).** The generator takes the file path and the model list
    (Price List `servicename` → base model id). It reads only On-Demand
    Standard Geo / In-region token rates (`input`, `output`, `cacheWrite`
    5-minute, `cacheRead`) and ignores Global, batch, long-context, 1-hour,
    Priority, Flex, reserved and Provisioned Throughput rows; prices are
    already per 1M tokens in this offer, and a per-1K unit is scaled ×1000.
    A listed model with no Geo / In-region input rate is reported missing.

  Decisions, unit PR1b (2026-12-15; user, 2026-12-15: "any development work
  pending? if so do it today"; the user confirmed the numbers on a decision card, 2026-12-15):
  - **PR1b-D1 (agent).** The model list widens to every model the CL4
    capture shows in use in the sandbox (`cloudwatch-list-metrics.json` of
    `20261212b` and `20261213`, resolved through the `au.` / `apac.`
    profiles): `anthropic.claude-haiku-4-5-20251001-v1:0`,
    `anthropic.claude-opus-4-6-v1`, `anthropic.claude-sonnet-4-5-20250929-v1:0`,
    `anthropic.claude-sonnet-4-6` and `amazon.nova-micro-v1:0`. Reason: one
    unpriced model makes the account's whole today estimate `priceMissing`
    (*Today's cost fallback*), so the sandbox's Nova Micro traffic alone
    would hide every Claude estimate. The Claude 5.5 entries are unchanged.
  - **PR1b-D2 (agent).** Nova models are not in the
    `AmazonBedrockFoundationModels` offer but in the `AmazonBedrock` offer,
    where `servicename` is `Amazon Bedrock` for every model and the model
    is named in the usage type (`APS2-NovaMicro-input-tokens`). A model of
    the list may name a `usageTypeModel` (`NovaMicro`); the generator then
    reads `<REGION>-<model>-input-tokens`, `-output-tokens` and
    `-cache-read-input-token-count`, and ignores `-batch`. Nova has no
    cache-write rate, so `cacheWrite` is absent (a cache-write token count
    is then `priceMissing`, never 0). The CLI reads that offer with
    `--offer amazon`, whose default `source` is the `AmazonBedrock` offer URL.
  - **PR1b-D3 (agent).** Each entry's `source` is the versioned offer URL it
    was read from (Claude: `AmazonBedrockFoundationModels/20261214105736`;
    Nova: `AmazonBedrock/20261211204013`), `recordedAt` 2026-12-15, and
    `effectiveFrom` the term date the file gives (PR1-D3): 2026-11-01 for
    the Claude rows, 2026-12-01 for Nova Micro.

| Test | Proves |
|---|---|
| T-PR1 | The generator on a small fixture file: the entries for the listed models, per 1M tokens, the missing rates reported, nothing invented |
| T-PR2 | The generator makes no network call and writes only where told |
| T-PR3 | The committed entries pass `BedrockPriceEntrySchema`; no duplicate `(modelId, effectiveFrom)`; every model of PR1-D1 has an entry with the confirmed numbers (was: every captured model id; PR1 ran before CL4, PR1-D1) |
| T-PR4 | With the entries, the collector's today estimate (`estimateTodayCost`) on hourly token rows gives no `priceMissing` for a model that has an entry (the local run arrives with CL4) |
| T-PR5 | The generator on a small `AmazonBedrock` fixture reads a `usageTypeModel` model's input, output and cache-read rates per 1M tokens and ignores its batch rows; no cache-write rate is invented (PR1b-D2) |
| T-PR6 | Every model of PR1b-D1 has an entry with the confirmed numbers, and with them the collector's today estimate on the captured models (Claude 4.x and Nova Micro) is priced (PR1b-D1) |

### Three-source merge rules

When CloudWatch, CloudTrail, and Cost Explorer disagree, use this precedence for v1:

| Field | Source of truth |
|-------|-----------------|
| Account/model **cost** (yesterday) | Cost Explorer when rows exist; never token-priced; set `costEstimated: false` on model entries |
| Account/model **cost** (today) | Cost Explorer when rows exist; else token-based estimate (Today's cost fallback); `costFinalized: false`, `costEstimated: true` when token-priced |
| Account/model **tokens & invocations** (totals) | **CloudWatch** — authoritative for rollup-level metrics |
| `byUser` / `byService` token & invocation counts | **CloudTrail Lake** — only source with attribution |
| Per-user / per-service **cost** | Proportional split: `(entity tokens for model ÷ CloudWatch model tokens) × model cost` |
| Account **non-model cost** (`nonModel`) | **Cost Explorer only**: exact, `costEstimated: false`, never token-priced, never split to users/services. Omitted on today's rollup until Cost Explorer reports it |

CloudTrail user/service token sums may not equal CloudWatch model totals (sampling, timing, or untracked calls). Do not rebalance CloudWatch totals to match CloudTrail; keep breakdowns as recorded and accept small drift.

### Proposed collector amendments (audit A2)

> **Decided 2026-12-01 (agent decisions, Round 5).** 2 (Converse events),
> 3 (`_unattributed`) and 4 (the `SERVICE` list from a real account) are
> **adopted**: each closes a hole the proposal describes, and G1 and G5
> confirm the names. 1 is **adopted for inference-profile ARNs**, behind
> the `ModelResolver` port and cached per run; a provisioned-model ARN
> stays `other` with the ARN kept until a captured example exists
> (T-CL24). The two read actions join the collector role with unit CL5.

1. **Resolve ARN-form model IDs before normalization.** CloudTrail and CloudWatch can report an application inference profile ARN (the v1 `byService` mechanism) or a provisioned-model ARN instead of a foundation-model ID. Today these normalize to `other`. Proposed: the collector resolves profile ARNs with `bedrock:GetInferenceProfile` and provisioned-model ARNs with `bedrock:GetProvisionedModelThroughput` to the underlying foundation model, then calls `normalizeModelId`. Results are cached per run, and the two read actions are added to the collector role (`llm-usage-lens-<env>-collector` since CL5). An unresolvable ARN stays `other` with the ARN in `rawModelIds` (Data Model spec — *Model ID Normalization*). Cross-account resolution needs the same validation as *Inference profile tag resolution* step 2.
2. **Widen the CloudTrail event filter to the Converse API.** Step 3 and the sample query match only `InvokeModel`/`InvokeModelWithResponseStream`. Calls made through `Converse`/`ConverseStream` would then be missing from `byUser`/`byService`. Proposed: `eventName IN ('InvokeModel', 'InvokeModelWithResponseStream', 'Converse', 'ConverseStream')`; confirm the event names on real events in Phase 6. **Batch inference** jobs have no per-call CloudTrail invocation events, so batch tokens have no user or service attribution (Data Model spec — *Token-based charges that stay model cost*).
3. **Zero-denominator rule for the proportional split.** When a model has cost on an account-day but zero CloudWatch tokens (for example batch-only usage, or a metric gap), `entity tokens ÷ CloudWatch model tokens` is undefined. Proposed: never divide by zero. Attribute the whole model cost to a reserved `_unattributed` key in both `byUser` and `byService` (`costEstimated: true`, zero tokens and invocations). Also put the residual there when CloudTrail attribution sums to less than the model cost, so the per-model attribution maps sum to the model cost. `_unattributed` is distinct from `_untagged`, which means a call with no service tag.
4. **Ground-truth the Cost Explorer `SERVICE` filter (answered 2026-12-13, CL4: G5 confirms it; the filter is the G5 list).** Third-party models, possibly including Anthropic Claude, may bill through AWS Marketplace under per-model `SERVICE` names rather than the Bedrock service. If so, `Service = AmazonBedrock` would miss Claude cost entirely. Phase 6 ground-truth check: run read-only `aws ce get-dimension-values --dimension SERVICE` over a recent window in the bedrock-simulator sandbox. Record every `SERVICE` value that carries Bedrock usage, and set the collector filter to that explicit list (see *Cost Explorer `USAGE_TYPE` classification* — Third-party model billing).

### Inference profile tag resolution

Resolve `inferenceProfileArn` → service name in application code:

1. Prefer **tags on the CloudTrail event** if `service` is already present in `requestParameters` or resource tags in the event payload.
2. Else call **`bedrock:ListTagsForResource`** on the profile ARN (add to Lambda role; may require resource-based policies on member accounts for cross-account ARNs — validate in Phase 6).
3. Else derive from profile **name/ARN convention** only if your org standardizes names (document the convention in Settings onboarding).
4. If none apply → `_untagged`.

Direct `InvokeModel` / `InvokeModelWithResponseStream` without an inference profile → `_untagged` for service; SSO user still attributed when present in `userIdentity`.

### Shared code layout (monorepo)

The Next.js app and Lambda collector share schemas and model normalization without copy-paste:

```
/
├── apps/
│   ├── dashboard/              # Next.js (Phases 1–5)
│   │   ├── app/                # App Router pages + app/api/* Route Handlers
│   │   └── lib/
│   │       ├── data/           # server-only DynamoDB access
│   │       └── dynamodb.ts
│   └── collector/              # Lambda collector, package @llm-usage-lens/collector (Phase 6)
├── packages/
│   └── shared/                 # Zod schemas, models.ts, price table
│       ├── src/models.ts
│       ├── src/schemas/
│       └── package.json
├── scripts/                    # create-table, seed-* (run from repo root via pnpm)
├── docker-compose.yml          # DynamoDB Local
├── pnpm-workspace.yaml
└── ...
```

Besides schemas and model normalization, `packages/shared` may hold small pure, dependency-free utilities used by two or more of the dashboard, the collector and `scripts/` (e.g. `runBounded`, bounded-concurrency mapping — decided 2026-10-29). Nothing with I/O or AWS SDK imports.

Both apps depend on `@llm-usage-lens/shared` (workspace package). Phase 1 scaffolds the workspace; Phase 3 implements schemas in `packages/shared`; Phase 6 imports the same package in the collector bundle.

### Collector code layout (Round 5, 2026-12-01)

`apps/collector` is the workspace package `@llm-usage-lens/collector`.

| Path | Holds | Rule |
|---|---|---|
| `src/core/**` | The pipeline as pure functions: classify, merge, price, estimate, build rollups and the sync status | Imports no `@aws-sdk/*` (structure test, T-CL3) |
| `src/ports.ts` | `UsageProvider`, `CostSource`, `ModelResolver`, `AccountRegistry`, `RollupSink`, `Clock`, `Logger` | The only seam between the core and AWS |
| `src/sources/**` | Cost Explorer, CloudWatch and CloudTrail Lake adapters; the model and tag resolvers | One file per source |
| `src/sinks/**` | The DynamoDB writer and the account-registry reader | Writes only `ACCT#*` rollups and the `SYSTEM` sync status (T-CL17) |
| `src/config.ts`, `src/handler.ts` | Zod-validated configuration; the handler that wires the ports | A region other than `COLLECTOR_REGION` is refused (T-CL19) |
| `scripts/capture.ts`, `scripts/run-local.ts` | The read-only capture tool; a local run into DynamoDB Local | Never deployed |
| `scripts/run-sandbox.ts` | A local run of the real source adapters against one AWS account (the caller's SSO profile) into DynamoDB Local ([guide](../guides/collector-local-run.md)) | Never deployed; read-only AWS calls; `AWS_PROFILE` only, static keys in the environment refused; DynamoDB Local only |
| `test/fixtures/captured/**` | Sanitised answers captured from the simulator account | *Captured data* below |

(Agent decisions, 2026-12-01: the ports follow the `UsageProvider` build
note, so the merge is tested without AWS and the OpenTelemetry provider
stays a later swap; a fifth Vitest project, `collector`, runs its unit
tests in Node.)

(Agent decisions, 2026-12-14, sandbox local run, user: "Yes to all":
`scripts/run-sandbox.ts` collects only the caller's own account, refusing
when it is not an active registered account, so seed accounts cost no Cost
Explorer request or Lake scan; Cost Explorer is read with the assumed
`CostExplorerReadRole` (`--costs role`), the profile's own credentials
(`--costs profile`, a member account sees its own costs) or not at all
(`--costs skip`, an hourly run); a cost run is pinned to 12:00 UTC so the CE1
daily path runs (the local sync status then shows 12:00 UTC as its last run
and a zero duration, accepted for a local run); without `EVENT_DATA_STORE_ID` the CloudTrail Lake source is
skipped and `byUser`/`byService` stay empty. A standalone or source account
answers `ListMetrics` without `OwningAccounts` (CL4 capture), so the script
wraps the CloudWatch client to attribute those rows to the caller and to
drop the caller's own `AccountId` from `GetMetricData`; the Lambda's adapter
is unchanged, because it runs in the monitoring account. Reason: run the
real adapters end to end before the AWS set-up without changing deployed
code.)

~~**Registry read (agent decision, 2026-12-01, CL3 review).** The CL3
account-registry reader is a `Scan` filtered to `ACCT#*` / `META`, for
DynamoDB Local and v1 testing only: a `Scan` needs `dynamodb:Scan` on the
whole table, which Platform — *Data isolation* does not allow the collector.
The deploy waits for PERF-1b, after which the reader uses the registry
index by `Query` (implementation-phases — Phase 6 *Tasks*, Deploy
prerequisite).~~ *(Superseded 2026-12-09 by unit CL6: the reader is a
`Query` on the registry index and the role holds no `dynamodb:Scan`; see
*The registry read (unit CL6)* below.)*

**Negative amounts.** The Cost Explorer adapter asks for usage records
only; the core also drops a row with a negative amount and logs it,
because the stored schema is non-negative (T-CL4).

**Writes.** `BatchWriteItem`, 25 items a batch; unprocessed items are
sent again a bounded number of times with a growing wait; every item is
validated by `DailyRollupItemSchema` first; `expiresAt` is
`lastUpdatedAt` plus the configured retention
(`data.retention.dailyRollupDays`, default 365) (T-CL17).

**Partial failure.** A source error for one account fails that account
only: the others are written and the sync status is `partial` with one
error per failed account; when every account fails it is `error`
(T-CL15). `nextScheduledAt` is the next UTC hour (T-CL16).

- **The registry read (unit CL6, 2026-12-01).** `AccountRegistry` lists
  the accounts with one paginated `Query` on `gsi1pk = ACCOUNTS`
  (Data Model — PERF-1b), never a `Scan`. If the migration marker is
  absent the run stops with a clear error and writes nothing. The
  collector role's read is the index (`ACCOUNTS` partition), the `ACCT#`
  items and one `GetItem` of the `SYSTEM` marker (CL6-D1).
  Reason: a `Query` on one known partition reads only the registry and lets
  the role drop `dynamodb:Scan`.
  **Build decisions (unit CL6, 2026-12-09, agent decisions; Rule 00.3).**
  - **CL6-D1 — the marker read.** Before the list read the registry reads
    the PERF-1b marker (`PK = SYSTEM`, `SK = MIGRATION#ACCOUNT_REGISTRY`,
    Data Model — PB-D1) with one `GetItem`, on every run (as PB-D5). The
    role gets a separate `GetItem`-only statement with
    `dynamodb:LeadingKeys` ∈ `SYSTEM`. *Reason:* the marker lives under
    `SYSTEM`, which holds only the collector's own `SyncStatus` and
    migration markers, never identity or governance data; a `GetItem`-only
    statement adds no list or query on it.
  - **CL6-D2 — the index grant.** `dynamodb:Query` on `index/GSI1` is its
    own statement with `dynamodb:LeadingKeys` ∈ `ACCOUNTS`, so the role
    cannot query any other GSI1 partition (`IDENTS`, `ROLEGRANTS`,
    `AUDIT#…`). *Risk, checked at the first dev deploy:* the AWS
    condition-key page defines `LeadingKeys` as the partition key and does
    not say in words that a GSI `Query` is matched on the index's partition
    key; if the deployed role is refused, the run fails with
    `AccessDenied` before any source call and writes nothing (T-CL32's
    path), and the fix is a spec change, never a broader grant. The
    opposite failure — the key absent on a GSI `Query`, which
    `ForAllValues:StringLike` would let through to every GSI1 partition
    (projection `ALL`: `IDENTS`, `ROLEGRANTS`, `AUDIT#…`) — is closed by a
    second condition on the index statement, `Null`
    `dynamodb:LeadingKeys` = `false` (the key must be present; CL6
    review, 2026-12-09). The first dev deploy also runs a negative probe:
    a `Query` on `gsi1pk = IDENTS` from the collector role must return
    `AccessDenied`.
  - **CL6-D3 — no marker.** The registry throws
    `AccountRegistryNotMigratedError` ("account registry not migrated: run
    the PERF-1b backfill", no key or ARN in it, Rule 50.6); `runCollector`
    reads the registry before any source and before `SyncStatus`, so the
    run writes nothing and the previous `SyncStatus` stays. The Lambda
    invocation fails, so the CL5 error alarm fires. *Reason:* a silent
    empty run would overwrite `SyncStatus` with a false "success, 0
    accounts".
  - **CL6-D4 — no Scan fallback.** Unlike the dashboard's dual read
    (PB-D5), the collector has no `Scan` fallback. *Reason:* the fallback
    would need `dynamodb:Scan`, which cannot be limited to `ACCT#*`
    (Platform — *Data isolation*); the marker (PB-D6: written by the
    FoundationStack when it creates the table, decided 2026-12-09) therefore
    exists before the collector's first deploy.
  - **CL6-D5 — deactivated accounts** stay in the `ACCOUNTS` partition
    (the backfill moves them too) and are dropped in memory after
    `AccountMetaSchema` parses each item, as before. *Reason:* `active` is
    not a key attribute, and a filter expression saves no read capacity.

| Test | Proves |
|---|---|
| T-CL31 | The registry issues `Query` on GSI1 and no `Scan`, and pages on `LastEvaluatedKey` |
| T-CL32 | No marker → the run stops before any source call; `SyncStatus` is not overwritten |
| T-CL33 | The synthesised `CollectorStack` grants no `dynamodb:Scan`; `Query` is limited to the index |

### Captured data (Round 5, 2026-12-01)

The adapters are written against answers captured from the
bedrock-simulator sandbox account by `scripts/capture.ts`, run by a
person with their own SSO session. The tool issues only read calls
(`ce:GetCostAndUsage`, `ce:GetDimensionValues`, `cloudwatch:ListMetrics`,
`cloudwatch:GetMetricData`, `cloudtrail:LookupEvents`, and with an event
data store `cloudtrail:StartQuery` / `GetQueryResults`,
`logs:FilterLogEvents` on the invocation-log group,
`bedrock:ListInferenceProfiles`, `bedrock:ListTagsForResource` (tags of
the `APPLICATION` profiles only, listed with `typeEquals = APPLICATION`; the
default list holds only `SYSTEM_DEFINED` profiles, which take no tags — fixed
2026-12-12 after the first capture run stopped on `ValidationException`),
`sts:GetCallerIdentity`), needs an explicit profile and region, and
writes only under its output folder (T-CL2). Before anything is
committed it is **sanitised**: every 12-digit account id becomes a
documented placeholder, the same id always the same placeholder; an
email becomes `user<n>@example.com`; prompt and response bodies and any
key material are removed (Rules 50.6, 50.9; T-CL1, T-CL27). *Amended
2026-12-13 (agent decision, pending the user's card on the first real
capture; reason: the first sanitised capture still carried the SSO role's
IAM unique id and the permission-set name, which identify the account's
principals):* an IAM unique id (`AROA`, `AIDA`, `AGPA`, `AIPA`, `ANPA`,
`ANVA`, `ASCA`, `APKA` plus 16-17 characters) becomes `<prefix>EXAMPLE<n>`
(10 digits), and an `AWSReservedSSO_<set>_<16 hex>` role name becomes
`AWSReservedSSO_permission-set-<n>_0000000000000000`; the same value always
the same placeholder, and a second pass changes nothing. Raw captures
stay under `temp/`. ~~The simulator runs in `us-east-1`, so the fixtures
are `us-east-1` answers and say so;~~ *(amended 2026-12-13: the simulator
moved to `ap-southeast-2` because Bedrock is blocked in `us-east-1` for the
sandbox account, so the fixtures are Sydney answers;)* the collector's own region stays
`COLLECTOR_REGION` (Rule 50.7), and the adapters take the region as an
argument only in tests (agent decision, 2026-12-01: the answer shapes do
not depend on the region; the Sydney strings are confirmed at the first
live run).

*Capture tool details (agent decisions, 2026-12-01, unit CL1; reason: the
spec fixes only the profile and the region, and the rest must be
repeatable and leak nothing):* `--profile`, `--region` and `--out` are
required, `--days` defaults to 2 (the simulator runs on two UTC days); the
window is the last `--days` full UTC days, ending at the start of today
(exclusive); `--event-data-store` takes the store id only (letters, digits,
`-`, `_`) because it enters the Lake query text; Cost Explorer is always
called in `us-east-1` (Rule 50.7). Output: `raw/<name>.json` and
`sanitised/<name>.json` with the same names (fixed names or an index,
never a name from the data) and `manifest.json` (`tool`, `toolVersion`,
`region`, `days`, `calls`, `pages`, `capturedAt`; no account id); every
path is resolved and refused outside `--out`, and an `--out` inside the
repository is refused unless it is under the root `temp/` (the only
gitignored capture place; a relative `--out` would otherwise land in
`apps/collector/`, which is not ignored), with the message "--out inside
the repository must be under the repository's temp/ folder"; an `--out`
outside the repository is accepted only as an absolute path ("--out
outside the repository must be an absolute path"; coordinator ruling,
2026-12-01). The terminal shows only the
file count, and on a failure only the error's name, because an AWS error
message can carry an ARN with the account id (Rule 50.6). The sanitiser
treats a 12-digit run not adjacent to another digit as an account id
(ARNs, keys, values, and JSON held in strings such as `CloudTrailEvent` and
a log event's `message`); key material (`AKIA`/`ASIA` key ids, 40-character
mixed-case secrets, long tokens, `Bearer` values) becomes `[removed]`; in a
`ModelInvocationLog` record the input and output bodies become
`[removed]` and the token counts and metadata stay. *Amended 2026-12-01 (unit CL1, review
round 1, coordinator ruling: privacy gaps are blockers because the user
captures a real account):* the sanitiser fails closed. A log event's
`message` becomes `[removed]` unless it parses to a `ModelInvocationLog`
record, which is then scrubbed as above; in CloudTrail and CloudTrail Lake
rows, `messages`, `prompt`, `inputText`, `body` and every `content` at any
depth of `requestParameters` and `responseElements` (also inside JSON held
in strings) become `[removed]`. A 12-digit integer is an account id like
a 12-digit string and keeps its type; a 12-digit run is an id unless it is
part of a longer digit run (`432198765432.5` is replaced; a longer run
is kept because 13-digit epoch milliseconds must survive for the
adapters). Personal data is
replaced: every IPv4 address becomes `192.0.2.1` and every IPv6 address
`2001:db8::1` (RFC 5737, RFC 3849), including `sourceIPAddress`; an IAM
`userName` becomes `user-<n>`; the session part of an assumed-role ARN
(`assumed-role/<role>/<session>`) and of a `principalId`
(`AROA…:<session>`) becomes `session-<n>`, the same value always the same
`n` (since 2026-12-13 the `AROA…` id itself is masked too; see the
amendment above). **Placeholders:** the first two distinct account ids map to
`123456789012` and `111122223333`; the third and every later one map to
`000000000000`, so `LINKED_ACCOUNT` groups of three or more accounts merge
in the sanitised copy. That is accepted for the one-account sandbox
(Q-56-1); a capture of more accounts keeps its raw copy under `temp/` for
the counts. Details (agent decisions, 2026-12-01, same review round): the
`message` rule applies to any string `message` at any depth (it errs
toward removal); a numeric account id keeps its type, so the third
placeholder reads `0` as a number; documentation addresses (RFC 5737,
RFC 3849) are kept, and any other dotted quad (including a four-part
version string) is replaced; an IAM user ARN's name (`:user/<name>`)
becomes `user-<n>` like `userName`. *Amended again 2026-12-01 (unit CL1, review round 2, coordinator
ruling: a denylist of body keys cannot be complete):* **bodies are kept by
an allowlist.** Under every body parent — `requestParameters`,
`responseElements`, `additionalEventData`, and a `ModelInvocationLog`'s
`input` and `output` — only these keys survive, matched
case-insensitively: `modelId`, `guardrailIdentifier`, `guardrailVersion`,
`maxTokens`, `temperature`, `topP` (the `inferenceConfig` numbers),
`inputTokens`, `outputTokens`, `totalTokens`, `inputTokenCount`,
`outputTokenCount`, `inputContentType`, `outputContentType`, `stopReason`
and `latency` (`performanceConfig`), plus the containers that hold them
(`inferenceConfig`, `usage`, `performanceConfig`). Every other string under
a body parent becomes `[removed]`, numbers and booleans are kept only for
allowlisted keys, and the S3 body paths are dropped. A body string that is
not JSON (CloudTrail Lake's `{k=v}` rendering) becomes `[removed]`; a
string that parses to another JSON string is unwrapped and sanitised again,
at most three times, and `[removed]` beyond that. Reason: the collector
needs only the model, guardrail and token metadata (G1–G9), and anything
unknown under a body may be prompt or response text. The session
identities `userIdentity.sessionContext.sourceIdentity` and
`onBehalfOf.userId` become `user-<n>`, and an IPv4-mapped IPv6 address
(`::ffff:a.b.c.d`) becomes `2001:db8::1` as a whole. *Amended 2026-12-01 (unit CL1, review round 3; round 4 granted by the
user):* the user-name keys `username`, `sourceidentity` and `userid`
under `onbehalfof` are matched case-insensitively, both as JSON keys and
as `key=value` pairs inside a non-JSON string (CloudTrail Lake returns
the `userIdentity` column as `{k=v, …}` text), and each value becomes
`user-<n>`. An allowlisted numeric key (`maxTokens`, `temperature`,
`topP`, the token counts, `latency`) keeps only a number, and a string
there becomes `[removed]`; `modelId` keeps a string only in the model-id
shape (letters, digits and `.:-_/`, at most 200 characters), otherwise
`[removed]`. In a CloudTrail Lake result, an `eventJson` column and a row
that is a single string are bodies: `[removed]` unless they parse as JSON. Details (agent decisions, 2026-12-01, round 4): a `username` whose
whole value is an email becomes `user<n>@example.com` as before, while
`sourceidentity` and `userid` always become `user-<n>` (both are fake);
Lake handling applies under a `QueryResultRows` key; Bedrock's `performanceConfig.latency` is an enum, so it keeps exactly
`standard` or `optimized` (any other value becomes `[removed]`; coordinator
direction from the CL1 review, 2026-12-01, superseding the open point that
removed it). In `username=` text a comma not followed by a space is part
of the name, and an IAM user ARN's name ends at a comma, so the two map to
the same `user-<n>` (2026-12-01, CL2 first step). Details (agent
decisions, 2026-12-01, same review round, fail closed): a
`ModelInvocationLog` keeps its top-level metadata (`schemaType`,
`schemaVersion`, `timestamp`, `accountId`, `region`, `requestId`,
`operation`, `modelId`, `identity`, `inferenceRegion`, `errorCode`) and
treats every other top-level field like a body; any string outside a body
that is JSON-encoded text (such as a doubly encoded `CloudTrailEvent`) is
unwrapped the same way, at most three times, then sanitised; an unknown key
under a body becomes `[removed]` as a whole, container or not. A capture is
run by a
person into `temp/`; only sanitised files may be copied into
`test/fixtures/captured/**` (CL4).

### Ground-truth checks (Round 5, 2026-12-01)

Answered by unit CL4 from the captured data, before the adapters are
frozen. Each answer replaces an "unverified" statement in this spec.

| # | Question | Decides |
|---|---|---|
| G1 | Are `InvokeModel`, `InvokeModelWithResponseStream`, `Converse` and `ConverseStream` in CloudTrail, and with which `eventCategory`? | Whether the organisation trail and the event data store need Bedrock **data** events (a set-up step) |
| G2 | Do those events carry input and output token counts? | Whether `byUser` and `byService` tokens can come from CloudTrail at all. **If not, CL4 stops after this report**: the source of attribution tokens is then a spec amendment and, for invocation logs, a user decision |
| G3 | Which field holds the caller for an assumed-role session? | The identity passed to `canonicalUsageIdentity` |
| G4 | Where is the inference-profile ARN in the event, and what does `modelId` hold then? | The service and model resolution |
| G5 | Which Cost Explorer `SERVICE` values carry Bedrock usage? | The service filter, an explicit list in `packages/shared` |
| G6 | The exact `USAGE_TYPE` strings and their units | The classification table |
| G7 | How is "usage records only" asked for (`RECORD_TYPE`)? | The Cost Explorer request |
| G8 | Which CloudWatch metrics and dimensions exist, and what is `ModelId` for a call through a profile? | The CloudWatch request and the model resolution |
| G9 | The shape of a model invocation log record, metadata only | Kept for the evaluation the Phase 6 set-up list asks for |

**Answers (unit CL4, 2026-12-13).** From the two sanitised captures in
`apps/collector/test/fixtures/captured/` (`20261212b`, taken 12 Dec 22:59
UTC over 10-11 Dec; `20261213`, taken 13 Dec 00:01 UTC over 11-12 Dec), one
sandbox account, `ap-southeast-2`, SSO caller, the simulator's two runs
(11 Dec 05:29 and 12 Dec 21:44 UTC). The capture used `LookupEvents`, not
CloudTrail Lake; the event JSON is the same record Lake stores.

| # | Answer |
|---|---|
| G1 | `InvokeModel`, `Converse` and `ConverseStream` are present, all with `eventCategory: "Management"` and `managementEvent: true`, so the trail needs **no Bedrock data events**. `InvokeModelWithResponseStream` was not called by the simulator and is unverified; it is treated like the others. Failed calls carry `errorCode` and are not usage. |
| G2 | **Yes.** `additionalEventData.inputTokens` and `outputTokens` (numbers) are on 41 of the 46 successful runtime events. The five without: three `ConverseStream` and two `InvokeModel` on `amazon.nova-micro-v1:0`. CL4 continues; an event without token counts adds an invocation but no tokens, and CloudWatch stays the token denominator (*Three-source merge rules*). |
| G3 | `userIdentity.type` is `AssumedRole`; the caller is the session part of `userIdentity.arn` (`assumed-role/<role>/<session>`), the same as after `:` in `userIdentity.principalId`. IAM Identity Center calls also carry `userIdentity.onBehalfOf.userId` (an identity-store id, not an email). The collector passes `userIdentity.arn` to `canonicalUsageIdentity`. |
| G4 | `requestParameters.modelId` holds what the caller sent: a bare model id (`amazon.nova-micro-v1:0`), a system profile id (`au.anthropic.claude-sonnet-4-6`), a system-profile ARN, or an **application-profile ARN** (`…:application-inference-profile/<id>`). `resources[0].ARN` is the foundation-model ARN for a system profile and the application-profile ARN for an application profile. An application-profile ARN is resolved to its model and its `service` tag through `ListInferenceProfiles` (`typeEquals: APPLICATION`) and `ListTagsForResource`, once per run. |
| G5 | `Amazon Bedrock` (Amazon models such as Nova, guardrails) and one **Marketplace `SERVICE` per Anthropic model**, named `<Model> (Amazon Bedrock Edition)`, e.g. `Claude Sonnet 4.6 (Amazon Bedrock Edition)`, `Claude Haiku 4.5 (Amazon Bedrock Edition)`. A `Service = Amazon Bedrock` filter would miss all Claude cost. The filter is `Amazon Bedrock` plus every `SERVICE` ending in ` (Amazon Bedrock Edition)`, read with `GetDimensionValues` each run. |
| G6 | Sydney prefix `APS2-` (the placeholder regex holds). Amazon models: `APS2-NovaMicro-input-tokens` / `-output-tokens`, unit `1K tokens`. Anthropic (Marketplace): `APS2-MP:APS2_InputTokenCount-Units` / `APS2-MP:APS2_OutputTokenCount-Units`, unit `1M tokens`; the model is **not** in the usage type, only in `SERVICE`, so `classifyUsageType` takes the optional `service` argument. Guardrails: `APS2-Guardrail-{ContentPolicy,SensitiveInformationPolicyPaid,TopicPolicy,WordPolicy}UnitsConsumed`, unit `TextUnit`. |
| G7 | `RECORD_TYPE` values seen: `Usage` and `Tax`. Usage records only = filter `RECORD_TYPE = Usage`. |
| G8 | Namespace `AWS/Bedrock`; metrics `Invocations`, `InputTokenCount`, `OutputTokenCount`, `InvocationLatency`, `InvocationClientErrors`, `TimeToFirstToken`, `EstimatedTPMQuotaUsage`; dimensions `ModelId`, `ProjectId` (and no dimension). `ModelId` is the system-profile id for a call through one (`au.anthropic.claude-sonnet-4-6`) and the **application-profile id** (the ARN's last segment) for a call through an application profile. |
| G9 | A record is JSON: `timestamp`, `accountId`, `region`, `requestId`, `operation`, `modelId`, `input` {`inputContentType`, `inputBodyJson`, `inputTokenCount`}, `output` {`outputContentType`, `outputBodyJson`, `outputTokenCount`}, `identity.arn`, `inferenceRegion`, `projectArn`, `schemaType`, `schemaVersion` (41 of 62 records in `20261213`; the sanitiser removes the bodies, and removes the whole `message` of the other 21, which did not parse as that record). It carries token counts and the caller for every call, including the streaming calls CloudTrail logs without tokens (G2). Not used by v1; kept for the Phase 6 set-up evaluation. |

*CloudTrail Lake row (agent decision, CL4, 2026-12-13; reason: the event
JSON is the record the capture holds, so the adapter parses one shape):*
the query selects `eventJson` for `eventSource = 'bedrock.amazonaws.com'`,
the four runtime event names, no `errorCode`, in the window; each result
row is `[{ eventJson: <string> }]` and the adapter parses it as the G1-G4
fields above.
