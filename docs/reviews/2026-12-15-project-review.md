# Project review: gaps and improvements (2026-12-15)

A read-only review of the whole repository (code, infrastructure, specs,
docs, tests, CI) against the specs and the implementation-phases plan. No
code was changed. This file is the only thing the review added.

- **Reviewed at:** `main` `8c53403`, then re-checked against `c7bd78e`
  (the commits that landed during the review: PR1b prices, Phase 4.9b, the
  README refresh and the checkbox ticks).
- **Model:** Claude Fable 5.2, six parallel read-only sweeps (plan vs repo,
  dashboard server, dashboard UI, collector and shared, infra and CI, docs
  and tests), then a manual re-check of the top findings.
- **Not done:** no test suite, build, deploy or AWS call was run. Every
  finding comes from reading code, `git` and the GitHub REST API.

## How to read this

| Mark | Meaning |
|---|---|
| **Re-checked** | I read the code or the API answer myself after the sweep reported it |
| **Verified** | The sweep read the code and quoted the lines; I did not repeat it |
| **Suspected** | Inferred; needs a test, a capture or a browser to confirm |

Size: **S** under half a day, **M** about a day, **L** several days or a
spec decision first.

## Summary

The dashboard is in good shape. The server boundary, the route contract,
caching of authorization data, pagination, design tokens, lazy charts and
the time display all came back clean, and no ticked plan box was found with
missing work.

The risk sits in three places:

1. **The collector is not ready for its first deploy.** One missing IAM
   action stops the CloudWatch source, failures do not raise an alarm, and
   the per-account loop repeats an organisation-wide CloudTrail Lake query
   for every account. All are cheap to fix now and expensive to find in a
   live account.
2. **The repository is public, and the docs and controls assume it is
   private.** The Claude PR review is disabled, no release tag has ever been
   cut, and the main workspace has no dependency or code scanning.
3. **The always-loaded rules and several guides have drifted** (SAM,
   Netlify, "not built" statements), which misdirects every agent session
   that reads them.

```mermaid
quadrantChart
    title Impact against effort
    x-axis Low effort --> High effort
    y-axis Low impact --> High impact
    quadrant-1 Plan
    quadrant-2 Do first
    quadrant-3 Fill in
    quadrant-4 Reconsider
    "C1 IAM action": [0.08, 0.95]
    "C2 silent failures": [0.35, 0.9]
    "C3 Lake per account": [0.45, 0.8]
    "G1 public repo": [0.15, 0.85]
    "G2 no review, no tags": [0.2, 0.7]
    "C4 member profiles": [0.7, 0.75]
    "C5 usage-type 5.5": [0.2, 0.65]
    "P1 user attribution": [0.85, 0.8]
    "D1 doc drift": [0.4, 0.55]
    "U1 error pages": [0.45, 0.5]
    "T1 coverage in CI": [0.4, 0.4]
    "S1 access review CSV": [0.12, 0.45]
```

## Priority 1: fix before the collector's first deploy

### C1. The collector role cannot run the profile resolver (High, re-checked, S)

- `apps/collector/src/sources/profile-resolver.ts:56` calls
  `ListInferenceProfiles`.
- `infra/lib/collector-stack.ts:230` grants only
  `bedrock:GetInferenceProfile` and `bedrock:ListTagsForResource`.
- Any `au.`-prefixed or application-profile model ID triggers the list
  call, so the first deployed run gets `AccessDenied` in the CloudWatch
  source. Because of C2, nothing alarms.
- **Fix:** grant `bedrock:ListInferenceProfiles`, update the IAM text in
  the Platform spec and the stack test that pins the policy.

### C2. Persistent collector failures are silent, and days are lost (High, re-checked, M)

- The stack's only alarms are Lambda `Errors` and the schedule's
  `FailedInvocations`, both with `NOT_BREACHING`
  (`infra/lib/collector-stack.ts:141-171`). There is no DLQ or failure
  destination.
- A run whose every account failed still returns normally with
  `status: "error"` (`apps/collector/src/handler.ts:123-169`), so `Errors`
  stays at zero. A disabled rule or a stale `SyncStatus` raises nothing.
- The cost window is fixed at three days and the handler takes no event
  input. If the daily 12:00 UTC cost run fails three days running, those
  days keep estimated cost for good, and the next hourly run overwrites
  `SyncStatus` with `success`.
- Failure causes are reduced to an error name and are not logged.
- **Fix:** emit a metric (or throw) on `error` and on a failed cost run;
  add a "no successful run in 3 hours" alarm like the existing
  `UserSyncMissingRunAlarm`; accept an optional `{ from, to }` event for a
  manual backfill; log the cause without secrets.

### C3. CloudTrail Lake is queried once per account (High, re-checked for the loop, M)

- `handler.ts:123` loops over accounts and calls each source with one
  account. The Cost Explorer source memoises
  (`sources/cost-explorer.ts:83`); the Lake source does not
  (`sources/cloudtrail-lake.ts:142-151`), and its query has no account
  filter.
- With N accounts that is N identical organisation-wide scans an hour,
  each polled, run one after another. Lake bills per byte scanned.
- The query selects raw `eventJson` and aggregates in the Lambda; the spec
  describes a `GROUP BY`.
- Writes happen once at the end (`handler.ts:161`), so a timeout loses the
  whole run and its `SyncStatus`.
- The Lake SQL has never run against a real Lake store: the capture used
  `LookupEvents`.
- **Fix:** fetch each source once for all accounts, then build per account;
  aggregate in SQL; write per account. Prove the SQL on the sandbox before
  the organisation store.

### C4. Application profiles in member accounts never resolve (High, verified, M to L)

- One `BedrockClient` uses the collector's own credentials
  (`sources/aws-clients.ts:77`), and the profile calls are account-scoped.
- In the real multi-account layout, application-profile traffic from a
  member account becomes model `other` and service `_untagged`, while Cost
  Explorer cost lands on the right family with zero tokens. The
  one-account sandbox hides this.
- **Fix (needs a spec decision):** build the profile map from
  `CreateInferenceProfile` and `TagResource` events already in the
  organisation trail, or assume a read role per member account.

### C5. Claude 5.5 Cost Explorer rows may be classified as non-model (High, suspected, S)

- `packages/shared/src/usage-type.ts:56,72-73` was checked against the
  usage-type forms in `scripts/generate-bedrock-prices.ts:54-60`. A
  Marketplace-style row such as `APS2-MP:APS2_input_tokens_standard-Units`
  classifies as `unclassified`, and `…InputTokenCount_Global-Units` as
  `other`.
- No capture holds a 5.5 Cost Explorer row, so this is unproven. PR1b
  landed during the review and may have changed the table: re-check first.
- **Fix:** add test rows for the Price List forms; treat any `MP:` token
  usage type under an Edition service as that model family.

### C6. Other collector findings

| Finding | Severity | Evidence | Fix |
|---|---|---|---|
| A day two UTC days old is finalised as exact `$0` when its Cost Explorer row is missing; the spec measured lag up to 42 h and the last read is at 36 h | Medium, verified | `apps/collector/src/core/merge.ts:52,94-99` | Keep the day unfinalised when tokens exist with no row; read a longer window (same request count). S to M |
| One item over 400 KB fails the whole batch, every hour; non-person `byUser` keys are full session ARNs, so ECS task ids grow without bound | Medium, verified | `packages/shared/src/usage-identity.ts:18`, `apps/collector/src/sinks/rollup-writer.ts:56-78` | Key non-person callers by role, cap entries with an overflow bucket, isolate write failures per account. M |
| Cache tokens are never filled; streaming calls carry no tokens, so streaming users get no cost share | Medium, verified | `sources/cloudwatch.ts:24`, `core/fallback.ts:14-15` | Decide the open invocation-log evaluation (plan line 1682) before deploy. M |
| `DAILY_ROLLUP_RETENTION_DAYS` is never set by the stack, so the configured retention never reaches the collector | Low, verified | `infra/lib/collector-stack.ts:113-122` | Pass it. S |
| `USAGE_SOURCE=otel` is accepted and ignored | Low, verified | `apps/collector/src/config.ts:33-36` | Reject it or remove it. S |
| No deploy path in CI; plan lines 1683 and 1745 still describe `sam deploy` and a CD job | Medium, verified | `.github/workflows/llm-usage-lens-deploy.yml` | Decide manual or workflow, then amend the plan. S |

## Priority 2: repository and supply chain

### G1. The repository is public; the docs and controls assume private (High, re-checked, S)

- `gh api repos/fibaneza/llm-usage-lens` answers `"visibility": "public"`.
  `CLAUDE.md`, Rule 31 and `.github/ACTIONS.md:141-143` say "free private
  repo".
- Actions logs are world-readable. The deploy workflow prints `cdk deploy`
  output with the account ID, VPC, ARNs and hostname
  (`llm-usage-lens-deploy.yml:59-102`). It has never run, so nothing has
  leaked.
- `claude-assistant.yml:53-82` posts an acknowledgement with a write token
  for any commenter who types `@claude`, before the action's own actor
  check (verified by the sweep, not re-checked).
- **This is your decision.** Either make it private again, or keep it
  public and switch on what is now free: branch protection on `main` (no
  force-push, linear history, direct push still allowed), secret-scanning
  push protection, CodeQL, a `main`-only branch policy on the `dev` and
  `prod` environments, and an `author_association` gate on the assistant.
  Then correct the three docs.

### G2. No Claude review runs on GitHub, and no release has been cut (High, re-checked, S)

- `claude-pr-review.yml` is `disabled_manually`. The repository has zero
  tags, so the release audit that Rule 31 calls "the authoritative Claude
  review of what landed" has never fired from a tag.
- Work now lands straight on `main`, so nothing reviews it on GitHub.
- Ghost entries `ci.yml` and `dashboard-ci.yml` remain as disabled
  workflows (already known from issue #107).
- **Fix:** cut a baseline tag (`v0.1.0`) so later tags audit a bounded
  range; re-enable or delete the PR review workflow; update `CLAUDE.md`
  and `ACTIONS.md:286`.

### G3. No dependency or code scanning for the main workspace (Medium, re-checked, S to M)

- `.github/dependabot.yml` covers `github-actions` and
  `/tools/bedrock-simulator` only. The root pnpm workspace has no
  ecosystem entry, no `pnpm audit`, no dependency review, no CodeQL.
- The deploy has no image-scan gate. `next-auth` is pinned to a beta.
- **Fix:** an `npm` block for `/` with grouped updates, a
  `pnpm audit --prod --audit-level high` step in the `quality` job, and a
  scan step before `cdk deploy`.

### G4. A CI deploy drops optional inputs (Medium, re-checked, S)

- `llm-usage-lens-deploy.yml:86-102` passes neither `litellmAllowedHosts`,
  `litellmUserSyncSchedule` nor `basePath`.
- After a manual deploy that set them, the first CI redeploy removes the
  LiteLLM host allowlist (LiteLLM shows "not configured") and deletes the
  sync schedule and its alarm.
- `infra/test/deploy-workflow.test.ts` asserts only two inputs.
- **Fix:** pass them from `vars.*`; make the test cover every input key.

### G5. Infrastructure hardening

| Finding | Severity | Evidence | Fix |
|---|---|---|---|
| The table has PITR and `RETAIN` but no `deletionProtection` | Medium, re-checked | `infra/lib/foundation-stack.ts:173-182` | One line plus a Platform spec line. S |
| The ECR repository has no lifecycle policy; per-SHA tags grow without bound | Medium, re-checked | `foundation-stack.ts:286-289` | Keep the last N images. S |
| The OIDC deploy role trusts the environment with no ref condition; safe only if the GitHub environment has a branch policy, which could not be read | Medium, suspected | `infra/lib/dashboard-service/ci-deploy-role.ts:27-29` | Branch policy, reviewers on `prod`, a `refs/heads/main` guard, require green CI for the SHA. S |
| No DynamoDB throttle alarm and no AWS Budgets alarm, despite the cost posture; `App5xxAlarm` is inert (the operations guide admits it) | Medium, verified | `infra/lib/dashboard-service-stack.ts`, `docs/guides/operations.md` | Throttle alarm, a budget, a working 5xx alarm. M |
| `main` CI: 67 green, 16 failed, 16 cancelled of the last 99 pushes; cancelled runs contradict the claim that every `main` run completes; four recent failures were `e2e-dev` | Low to Medium, verified | `llm-usage-lens-build.yml:15-17` | Put `github.sha` in the `main` concurrency group; triage the `e2e-dev` flake. S |
| The `base-path` Playwright project is not in CI; `.husky/pre-push` does not run the `collector` project | Low, verified | `docs/guides/testing.md:145` | A nightly job; add the project to the hook. S |
| Devcontainer images run on `:latest`; `Dockerfile.backup` is tracked; no autoscaling; no read-only root filesystem | Low, verified | `.devcontainer/docker-compose.yml` | Pin, delete, decide. S |
| The Cost Explorer role template fixes the role name and trusts one environment, so dev and prod cannot share a management account | Low, verified | `infra/management/cost-explorer-read-role.yaml:32` | Parameterise the name. S |

## Priority 3: product gaps

### P1. No per-user or per-service data in the planned first deploy (High, verified, L)

With no Lake store the collector skips CloudTrail
(`apps/collector/src/sources/create-sources.ts:43-47`, SC-D7). In
single-account mode, Cost by user, Cost by service and My usage would be
empty for Bedrock. The invocation-log evaluation (plan line 1682) is the
open decision behind this and behind the streaming and cache-token gaps in
C6. Decide it before the deploy: it also settles C4.

### P2. Usage-type classification is only partly verified (Medium, verified, M)

Provisioned Throughput, batch, prompt cache and Knowledge Base patterns in
`packages/shared/src/usage-type.ts:30-44` are marked illustrative in the
spec (`system-architecture.md:448`). Real charges may land in
`unclassified`. A simulator capture with those features would settle it.

### P3. Units that landed without their review (Medium, suspected, S to M)

L3, L3b and L3c landed before their review blockers were fixed (plan lines
707, 716, 723), and the fix list lived in the gitignored `temp/`. These
are scoped LiteLLM read routes. One security-scope delta review would let
the three Verify boxes be ticked or reopened.

### P4. Open decisions that are yours

- Production gateway values (LiteLLM spec U2): combined totals stay hidden
  from Viewers and Leads until they are set.
- Collector pre-aggregates: `docs/future-improvements.md:577-590` says to
  decide at Phase 6 design, which has passed. Cheaper before the first
  live table than after.
- The in-person validation of the compact workspace (plan lines 1539,
  1548).

## Priority 4: dashboard

### Server (no High finding)

| Finding | Severity | Evidence | Fix |
|---|---|---|---|
| S1. The access-review CSV writes a hard-coded empty `litellmLink` column and drops the pending links it already reads, though the task is ticked and the spec's residual-risk text relies on it | Medium, re-checked | `app/api/access-review/route.ts:43,51`; `lib/data/access/access-review.ts:212-224` | Emit the link, append the pending rows, one test. S |
| S2. Password-user sign-in failures and lockouts leave no security event, so threat T23 has no detection signal (the master user has one) | Medium, verified | `lib/auth/password-credentials.ts:32-76`; `lib/auth/security-events.ts:11-15` | Add id-only events and a spec line. S to M |
| S3. The polled notifications route does sequential per-id reads and an uncached accounts read | Medium, verified | `app/api/notifications/route.ts:53-57,62,89-103` | `Promise.all` or `runBounded`; the cached read. S |
| S4. Six read paths call the uncached `getAllAccounts()`, which falls back to a full-table Scan when the registry marker is absent | Medium, verified | `lib/data/account-meta.ts:58-75,107`; callers in `app/api/teams`, `budget-resets`, `budget-reset-requests` | Use `getAllAccountsCached()`; remove the Scan fallback once the backfill has run everywhere. S |
| S5. Unbounded fan-outs: one LiteLLM call per team link at once; one member query per team | Low to Medium, verified | `app/api/litellm/orphans/route.ts:49`; `lib/manage/team-list.ts:32`; `app/api/litellm/org/route.ts:294` | `runBounded`, already used elsewhere. S each |
| S6. The access-review route has its own CSV escaper, weaker than `lib/csv.ts` (no formula rule, LT46) | Low, verified | `app/api/access-review/route.ts:25-28` | Use `toCsv`. S |
| S7. Six `lib/auth` files lack `import "server-only"` and are protected only transitively | Low, verified | `lib/auth/password-*.ts`, `master-user.ts`, `security-events.ts` | Add the import and a structure test. S |
| S8. Three registry entries are still `frozen: true` | Low, re-checked | `test/route-registry.ts:479,493,496` | Seed and unfreeze (finishes TC1). M |
| S9. The Access Control spec lists "the rate limit" as a control in three places and says "no rate limiting" in two | Low, verified | `2026-11-10-access-control.md:207,416,431,2163,2897` | Correct the spec or decide to add one. S |
| S10. `lib/litellm/operations.ts` is 1,510 lines; two LiteLLM route files hold business logic | Low, verified | `lib/litellm/operations.ts`; `app/api/litellm/users/route.ts` | Split by resource. M to L |

### UI

| Finding | Severity | Evidence | Fix |
|---|---|---|---|
| U1. No `error.tsx`, `not-found.tsx`, `global-error.tsx` or `loading.tsx` anywhere. Hidden routes answer `404` by design (83 `notFound()` calls), so users routinely see Next's unstyled page; a failed read outside a section boundary shows the bare application error | High, re-checked for the files; the loss of the shell is suspected | `apps/dashboard/app/` | Add `app/dashboard/not-found.tsx`, `error.tsx` and `app/global-error.tsx`, after a Design System line; update seven e2e assertions. M |
| U2. Every page has the same document title (WCAG 2.4.2, Level A) | Medium, re-checked | `app/layout.tsx:28-29` | A title template and a title per page from `lib/nav.ts`. S |
| U3. No skip link, though `id="main-content"` exists (WCAG 2.4.1, Level A) | Medium, verified | `app/dashboard/layout.tsx:97` | A focus-visible "Skip to content" link. S |
| U4. Date-range preset pills are 28px with no touch-size rule (Rule 40.6) | Medium, verified | `components/filters/DateRangePicker.tsx:48` | Use the control and touch tokens. S |
| U5. Two hand-built switches of different sizes while `components/ui/switch.tsx` has no importer | Medium, verified | `settings/litellm-panel/OperationGroup.tsx:50-69`; `settings/access/PasswordUsersSection.tsx:313-334` | Use `Switch`. S |
| U6. `SectionBoundary` catches errors and reports them nowhere (Rule 60.17) | Low, verified | `components/display/SectionBoundary.tsx:65-88` | `componentDidCatch` to a client error sink; none exists today. S to M |
| U7. Chart axes use `en-US` day order, the rest of the app `en-GB` | Low, verified | `components/charts/CostTrendChart.tsx:38` and two more | One shared UTC day formatter. S |
| U8. Dead code: `SparklineCell`, `ui/collapsible.tsx`; three files over 700 lines with several components each | Low, verified | `components/table/SparklineCell.tsx`; `litellm/team/MembersPanel.tsx` (1,059 lines) | Delete or adopt; split. S to M |

## Priority 5: documentation

### D1. Stale statements in always-loaded files (High for agent sessions, re-checked in part, M)

The README refresh during the review fixed Rule 00's Netlify row. Still
present at `c7bd78e`:

- `docs/guides/github-best-practices.md:358,541,630` still say Netlify and
  SAM.
- `.claude/rules/60-coding-standards.md:47` says the performance units are
  "specified, not built"; PERF-0 to PERF-4 are on `main`.
- Plan lines 1678, 1683 and 1745 describe a SAM stack and a CD job; the
  collector is CDK.
- `CLAUDE.md` and Rule 60.20 say full journeys arrive in Phase 5; five
  journey specs exist.
- `docs/guides/claude-desktop-context.md:35-46` is a 9 December status
  snapshot. Replace it with a pointer to `/phase-status`.
- The collector is named `bedrock-cost-collector` in `CLAUDE.md` and the
  System Architecture spec, and `llm-usage-lens-<env>-collector` in the
  stack.

### D2. A reference to another repository remains (Medium, re-checked, S)

`.github/ACTIONS.md:951` plans a move into `fibaneza/AWS_CFN_Samples`,
against your rule of 15 December that this repository is self-contained.
`.claude/commands/obsidian-sync.md:60` links an external repository and
needs an MCP server that `.mcp.json` does not define.

### D3. Rules 10.3, 50.4 and 30 have become change logs (Medium, verified, M)

Rule 10.3 holds about 530 words of per-unit amendments and Rule 50.4
repeats about 350 of them. Both restate the Access Control permission
matrix and `test/route-registry.ts`, against Rule 00.4. These rules load
into every session, so the cost is paid on every turn.

**Recommendation:** keep the invariants (`401`, `403` before parsing,
`no-store`, never on one's own identity) and one table mapping a route
family to its matrix section; move the history into the spec. The same
for Rule 30's seven dated exceptions.

### D4. Smaller items

- `docs/guides/learning-path.md` carries its own copy of the plan's
  checkboxes, already out of step. Link to the plan instead.
- Five broken relative links (for example `ACTIONS.md:17` to
  `workflows/labels.yml`; `ACTIONS.md:837` names `middleware.ts`, now
  `proxy.ts`).
- Not indexed in `CLAUDE.md`: `collector-capture.md`,
  `collector-local-run.md`, `identity-linking-test.md`,
  `planner-session.md`.
- `docs/plans/README.md` lists built rounds as queued and has not applied
  its own rule of removing a plan once its units are on `main`.
- `docs/future-improvements.md`: "App team rename and delete" and
  "LiteLLM team list view" are built and should leave the list.
- `claude-code-review.yml:109` tells the release audit that Rule 60 asks
  for 80% coverage; no such rule exists.
- Missing: an architecture diagram for the dashboard platform, and an
  index of decisions (they sit inline as D-ids across 12,000 spec lines).

## Priority 6: tests

Size at `8c53403`: 676 test files, about 9,200 written cases, 210,000
lines of test code against 79,000 of source (2.6 to 1).

| Finding | Severity | Evidence | Fix |
|---|---|---|---|
| T1. Coverage is measured by hand and never in CI; the baseline is from 17 November | Medium, verified | `vitest.config.ts:102`; `docs/guides/testing.md:337` | A non-blocking coverage job that publishes lcov, then a ratchet. M |
| T2. 74 test titles cite review rounds, which Rule 60.24a says are not a source | Medium, verified | e.g. `components/ranking/RankingContent.test.tsx:394` | Retitle to the spec line. S |
| T3. 52 `it.each` tables exceed eight rows, several outside security | Medium, verified | `packages/shared/src/usage-type.test.ts:167` (30 rows) | One row per class or a recorded reason. M |
| T4. `write-routes.integration.test.ts` (853 lines) repeats the 403 cases the shared contract suite covers | Medium, suspected | `app/api/__tests__/write-routes.integration.test.ts:418-426` | Remove after a security-scope check (Rule 60.24a). M |
| T5. Modules no test imports, most important first: `lib/auth/password-policy.ts`, `lib/api/admin-scope-routes.ts`, `lib/data/access/team-lead.ts`, `app/api/litellm/key-requests/decision.ts` | Medium, suspected (may be covered through routes) | import analysis | Confirm with a coverage run (T1), then fill. M |
| T6. The test clean-up never recorded its before and after figures | Low, verified | `docs/guides/testing.md:317-335` | Record them. S |
| T7. The LiteLLM contract snapshot is 1.109.1; local dev runs 1.111.1 | Low, verified | `docs/litellm/openapi.json`; `docs/guides/litellm-admin.md:17` | Refresh the snapshot. S |

## What is clean

- **Route contract:** all 105 Route Handlers are registered; session, then
  permission, then parsing; `Cache-Control: private, no-store`; the
  `{ data }` / `{ error }` shape.
- **Boundaries:** `server-only` on `lib/data` and `lib/litellm`; no AWS
  SDK or data import in client code; no raw `process.env`, `any`,
  `@ts-ignore` or `console.log`.
- **Caching:** authorization is read per request; scope filtering runs
  after the cache read.
- **Data:** every `Query` paginates; the cost invariant, rounding and UTC
  bucketing in the collector are correct; fixtures hold placeholder
  account ids only.
- **UI:** no raw colours, all charts lazy and in `ResponsiveContainer`, no
  client pages, no global state, instants through `lib/sydney-time.ts`.
- **CI and container:** every action pinned by SHA, least-privilege
  permissions, no `pull_request_target`; digest-pinned base image,
  non-root user; Node 24.22.3 consistent.
- **IAM:** task and collector roles scoped by `LeadingKeys`; TLS-only
  internal ALB; PITR on the table.
- **Plan:** about 25 ticked boxes spot-checked, none with missing work.

## Suggested order of work

| # | Unit | Covers | Size |
|---|---|---|---|
| 1 | Decide the repository's visibility and switch on the matching controls | G1, G2 | S (your decision) |
| 2 | Collector deploy-readiness | C1, C2, C3, C6 (retention, `otel`) | M to L |
| 3 | Decide the attribution source (invocation logs or Lake) | P1, C4, cache and streaming tokens | Decision, then L |
| 4 | Supply-chain chore | G3, G4, G5 (deletion protection, ECR lifecycle) | M |
| 5 | Docs drift sweep and rule restructure | D1, D2, D3, D4 | M |
| 6 | Dashboard states and accessibility basics | U1, U2, U3, U4, U5 | M |
| 7 | Server follow-ups | S1 to S8 | M |
| 8 | Test health | T1, T2, T6, then T3 to T5 | M |

Units 2 and 3 gate the collector deploy. The rest are independent of each
other and touch disjoint files, apart from the implementation-phases spec.

## What this review did not cover

- No suite, build or browser run; counts are static.
- `lib/litellm/gateway.ts`, `allowlist.ts` and `client.ts` in depth; the
  password set-up and reset flow; `step-up-actions.ts`.
- Per-route audit-record completeness on success paths.
- Whether a busy day's rollup cache entry can pass Next's 2 MB limit.
- `tools/bedrock-simulator/`, `poc/`, `.github/scripts/claude/`.
- GitHub branch-protection and environment settings (the API refused).
- The specs were searched, not read end to end.
