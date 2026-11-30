# Run plan — Phase 5 polish and Phase 6 collector code, in parallel

From the planner, 2026-12-01. Package: `temp/planner/phase5-6/` (spec text,
briefs, workflow designs, the user's AWS steps). Rules for every unit:
`.claude/rules/**`, `.claude/prompts/worker_prompt.md`,
`temp/planner/process/adopted-run-rules.md`,
`temp/planner/mgmt-round2/review-lessons.md`.

## 1. The ask

The user, 2026-12-01: "Plan the next round: Phase 5 polish (error
boundaries, empty states, WCAG 2.5.3 shell fix, AEDT display) and Phase 6
collector code in parallel (apps/collector against the bedrock-simulator
data); list the AWS account steps I must do myself."

## 2. What the repository shows (read, nothing run)

Phase 5:

- **Error boundaries.** `components/display/Panel.tsx` wraps its body in
  `SectionBoundary` (Suspense, error alert, Retry, `resetKeys`). 40 files
  render a `Panel` and 17 a `SectionBoundary`, but about 27 content,
  section and panel components use neither by name (most of Settings →
  Access, the team Edit page panels, `UsersContent`, `TeamsContent`,
  `ServicesContent`, `UserDetailContent`). Some are wrapped by a parent
  (`AccessSection`, `SettingsSection`); which are not is unknown until an
  inventory is made.
- **Empty states.** `EmptyState` is rendered in 20 files; no list says
  which sections have none.
- **WCAG 2.5.3.** Four shell controls carry an `aria-label` that may not
  contain the visible text: the sidebar brand link
  (`AppSidebar.tsx:91`), the user menu (`UserMenu.tsx:75`, visible
  initials), the date presets (`DateRangePicker.tsx:31-33`, visible
  `7D/30D/90D`) and Search (`CommandMenu.tsx:62`). The brand line changed
  in FX2 (2026-11-26), after the task was written, so the list must be
  taken again from axe 4.14. `@axe-core/playwright` is held at `~4.11.3`.
  Eight e2e specs and three component tests select by these names.
- **AEDT.** `components/litellm/sydney-time.ts` formats in
  `Australia/Sydney` for the LiteLLM views only (LiteLLM LD20). About 17
  other components and `lib/format-last-run.ts` format instants on their
  own, in UTC or the browser's zone.

Phase 6:

- `apps/collector` does not exist. `packages/shared` has the rollup,
  sync-status and account schemas, `classifyUsageType`, `normalizeModelId`,
  `canonicalUsageIdentity`, `COLLECTOR_REGION`, `runBounded`.
- **The price table does not exist** (`packages/shared/src/prices/`), and
  the shared rollup schema has neither `priceEffectiveFrom` nor
  `priceMissing`, although the Data Model lists both; a model's `cost` is
  required there.
- The `bedrock-usage` table, its resource policy and the CMK belong to the
  CDK FoundationStack; the Platform spec reserves a `CollectorStack` and
  calls the move from SAM to CDK "a Phase 6 amendment".
- **The simulator runs in `us-east-1`** in one sandbox member account
  (`tools/bedrock-simulator/samconfig.toml.example`), with `us.` profiles.
  The collector's region is `ap-southeast-2` (Rule 50.7). The sandbox has
  no CloudTrail Lake event data store and no monitoring account.
- **No captured AWS response is in the repository.** Every usage-type
  string, the Cost Explorer `SERVICE` value, the CloudTrail field layout
  and the token fields are marked unverified in the System Architecture
  spec. The simulator spec says Bedrock invocations are CloudTrail *data*
  events; the System Architecture sample query assumes *management*
  events. Only a real event settles it.
- Two user-only items are open in the spec: whether a role with
  `ce:GetCostAndUsage` may exist in the management account, and which
  account hosts what.

## 3. Decisions

Agent decisions under the Decision policy unless marked; each is written
into the spec text of `spec-changes.md` with its reason.

| # | Decision | By, reason |
|---|---|---|
| D-56-1 | The four Phase 5 tasks and the collector code run now, before L7, L8, the PERF units and the rest of Phase 5 | **User, 2026-12-01**; recorded as a dated exception in Rule 30 |
| D-56-2 | "Collector code" is everything that needs no AWS deployment: the package, the pipeline, the source adapters against captured simulator data, the DynamoDB writer, a local run into DynamoDB Local, and the stack definition (`cdk synth` only). Deploying, the account set-up, the live table and the *Refresh now* button are not in this round | The user's words "collector code"; deploying is the user's action (Decision policy) |
| D-56-3 | Phase 5 is split into four units, one branch and one squash commit each | Rule 30.4 |
| D-P-1 | Label in Name: an accessible name **begins with the control's visible text**, then says the purpose. The list of controls is taken from axe 4.14 on every nav page first | The fix the task names; WCAG 2.5.3 |
| D-P-2 | `@axe-core/playwright` goes to the newest `~4.14` release in the same unit; a new violation on the shell is fixed there, one elsewhere is listed for P5S1 or P5S2 | One change makes the hold unnecessary |
| D-P-3 | One formatter module, `apps/dashboard/lib/sydney-time.ts` (the LiteLLM one, moved). An **instant** shows in `Australia/Sydney` with its zone label (AEDT or AEST); a **UTC calendar day** is never shifted and keeps its "UTC" label (Rule 20.1) | LiteLLM LD20 (user, 2026-11-15) |
| D-P-4 | The zone is fixed in v1; the formatter always passes the zone, so the server and the browser render the same text. Relative times keep the Sydney time in the title. Exports and API answers stay ISO 8601 UTC | No hydration mismatch; machine-readable output is not a display |
| D-P-5 | A **section** is each titled region of a page. Every section has a boundary, a skeleton and, where it lists or charts rows, an empty state that differs from the error state. The first step of each unit is the inventory (page, section, boundary, skeleton, empty state, test) | The Verify bar "one chart failing doesn't crash the page"; Rule 40.4 |
| D-P-6 | Tests: one failure-isolation case per page, one empty case per section class; the `seed-empty` walk is a check after both units land, not a local Playwright run | Rule 60.24a; the user's e2e direction of 2026-11-30 |
| D-C-1 | The collector's stack is a CDK `CollectorStack` in `infra/`, not SAM | The table, its resource policy, the CMK and the SSM parameters are already CDK; one tool, one test project; the Platform spec reserved the stack. Reversible until a deploy |
| D-C-2 | Layout: `apps/collector` (`@llm-usage-lens/collector`); `src/core/**` is pure and imports no AWS SDK; `src/sources/**` and `src/sinks/**` hold the SDK code behind ports (`UsageProvider`, `CostSource`, `ModelResolver`, `AccountRegistry`, `RollupSink`, `Clock`, `Logger`); a fifth Vitest project, `collector` | The `UsageProvider` build note; the core is testable without AWS |
| D-C-3 | Audit A2 proposals: **2** (Converse events), **3** (`_unattributed`) and **4** (the `SERVICE` list from a real account) are adopted; **1** (ARN to model) is adopted for inference-profile ARNs, behind `ModelResolver`; a provisioned-model ARN stays `other` until a fixture exists | Each closes a known hole; the simulator produces profile ARNs and no provisioned model |
| D-C-4 | Nine **ground-truth checks** (G1–G9) are answered from the captured data before the adapters are frozen. If G2 shows that CloudTrail events carry no token counts, CL4 stops after its report and the planner amends the spec | The spec marks these unverified; a wrong guess here is a wrong bill |
| D-C-5 | The fixtures come from the simulator in `us-east-1` and say so. Adapters take the region as an argument in tests; the handler reads only `COLLECTOR_REGION` | Rule 50.7 is not widened; the response shapes do not depend on the region |
| D-C-6 | The price table ships with its schema, lookup and tests and with **no production entry**. Real Sydney prices are added later from figures a person reads from the pricing page | The spec: "read from the rendered page by a person"; an agent never invents a price |
| D-C-7 | The stored model entry may omit `cost` only with `priceMissing: true`. The read schema keeps its output type (a missing cost reads as `0` with the flag), so no dashboard consumer changes in this round. Showing "price missing" instead of `$0.00` is unit PM1, **required before the collector goes live** | The Data Model already lists both fields; changing every consumer now would collide with the four Phase 5 units |
| D-C-8 | The collector writes only `ACCT#*` rollups and the `SYSTEM` sync status, in batches of 25 with a bounded retry of unprocessed items; `expiresAt` comes from the configured retention | Platform — *Data isolation*; Data Model — *TTL* |
| D-C-9 | Captured data is sanitised before it is committed: account ids become the documented placeholders, emails become `user<n>@example.com`, prompt and response bodies and any key material are removed. Raw captures stay under `temp/` | Rules 50.6, 50.9 |

### Questions

| # | Question | Default while unanswered | Gates |
|---|---|---|---|
| Q-56-1 | **User only.** Is the dashboard's AWS account (the FoundationStack table) the observability account that will run the collector? (a) the same account; (b) two accounts | (a) is assumed by the table's resource policy | CL5 only |
| Q-56-2 | **User only** (open in the spec since 2026-11-14). Does company policy allow a role in the management account with `ce:GetCostAndUsage`, trusted by the collector's role? | The code is built for "yes"; "no" makes every cost a list-price estimate and is a spec amendment | CL5 and the deploy |
| Q-56-3 | **User only.** A small CloudTrail Lake event data store in the sandbox (7 days, deleted afterwards), so the capture includes a real query result? | No: the CloudTrail adapter is built from the documented result shape and from raw events | Nothing; it raises confidence |
| Q-56-4 | **User only.** Move the simulator to `ap-southeast-2` (a simulator change, model access in Sydney)? | No, later: recommended before the first live verification | Nothing in this round |
| Q-56-5 | For P5L only, one local run of `e2e/accessibility.spec.ts` after the axe upgrade? (The user's direction of 2026-11-30 is no local e2e.) | No local run; CI is the gate. Recommended: yes, this one spec | Nothing |

## 4. Units

| Unit | Title | Session | Worktree | Branch | Depends on | Review |
|---|---|---|---|---|---|---|
| PC0 | Spec for the round (`spec-changes.md` Part A) | the coordinator | `pc0` | `docs/phase5-6-round` | — | spec-guardian |
| P5L | Label in Name on the shell, axe 4.14 | `litellm_worker` | `p5l` | `feature/phase-5-label-in-name` | PC0 | quality + UI |
| P5T | Sydney time display, app-wide | `improvements_worker` | `p5t` | `feature/phase-5-sydney-time` | PC0 | quality + UI |
| P5S1 | Section states: Usage pages | `litellm_worker` | `p5s1` | `feature/phase-5-section-states-usage` | P5L | quality + UI |
| P5S2 | Section states: Management, Settings, Account | `improvements_worker` | `p5s2` | `feature/phase-5-section-states-manage` | P5T | quality + UI |
| CL1 | Collector package and the capture tool | `bedrock_worker` | `cl1` | `feature/phase-6-collector-scaffold` | PC0 | quality; security scope |
| CL2 | Collector core: classify, merge, price, estimate | `bedrock_worker` | `cl2` | `feature/phase-6-collector-core` | CL1 | quality + spec-guardian |
| CL3 | Handler, DynamoDB writer, sync status, local run | `bedrock_worker` | `cl3` | `feature/phase-6-collector-handler` | CL2 | quality; security scope |
| CL4 | Source adapters against captured simulator data | `bedrock_worker` | `cl4` | `feature/phase-6-collector-sources` | CL3; **the user's capture** | quality + spec-guardian; security scope |
| CL5 | `CollectorStack` (synth only) and the runbook | `bedrock_worker` | `cl5` | `feature/phase-6-collector-stack` | CL4; Q-56-1, Q-56-2 | quality + spec-guardian; security review |

Worktrees are under `.claude/worktrees/`. Each unit is a fresh session.

## 5. What each unit delivers

**PC0.** Part A of `spec-changes.md`: the Rule 30 exception, the round's
section in implementation-phases with the unit checkboxes and Verify
lines, Rule 20.15 and Design System — *Time display*, *Accessible names on
the shell*, *Section states*, and System Architecture — *Collector code
layout*, *Ground-truth checks*, the A2 decisions and the CloudTrail
event-category note. No code.

**P5L.** The axe 4.14 list of mismatches on every nav page; the accessible
names of the four shell controls by D-P-1; the component tests and every
e2e selector that names them; `@axe-core/playwright` at `~4.14`.

**P5T.** `lib/sydney-time.ts` (moved, the old path removed); every instant
on every page through it, with the zone label: the sync badge and
`format-last-run.ts`, audit rows, notifications, the access sections, the
Users panels, the LiteLLM panels (unchanged text). UTC days untouched. A
structure test that no other file formats an instant.

**P5S1.** The inventory for Overview, My usage, Team usage, Ranking,
Cost by department, team, service and user (lists and details); a
boundary, a skeleton and an empty state for every section that lacks one.
Owns any change to `Panel`, `SectionBoundary` and `EmptyState`.

**P5S2.** The same for Management (Users and the user page, Team list,
team page and Edit page, LiteLLM tabs and the user and team pages,
Organisation, Audit), Settings (AWS accounts, Sync and data, LiteLLM,
Access) and Account. Imports the shared primitives, edits none.

**CL1.** The workspace package, its TypeScript, lint and Vitest wiring, the
ports as types, the structure test for the pure core, and
`scripts/capture.ts`: a read-only capture of Cost Explorer, CloudWatch,
CloudTrail and invocation-log metadata from one account, with the
sanitiser of D-C-9.

**CL2.** The pure pipeline: Cost Explorer rows to model and non-model
cost, the three-source merge, the two-day rule, today's fallback with the
effective-dated price table (schema and lookup in `packages/shared`), the
proportional split with `_unattributed`, the rollup built and validated by
`DailyRollupItemSchema`, and the two price fields in the shared schema
(D-C-7).

**CL3.** The handler around the ports, the validated configuration, the
DynamoDB sink (D-C-8), the sync status with partial failures and the next
run time, the structured warnings, and `scripts/run-local.ts`, which runs
the handler with in-memory sources into DynamoDB Local.

**CL4.** The ground-truth report (G1–G9) from the user's capture; the
sanitised fixtures; the Cost Explorer, CloudWatch and CloudTrail Lake
adapters and the model and tag resolvers against them; the usage-type
table and the `SERVICE` list replaced by the captured values; the local
run fed from the fixtures, so the dashboard shows simulator data from
DynamoDB Local.

**CL5.** `CollectorStack` in `infra/`: the function, its role with exactly
the listed actions, the hourly schedule, reserved concurrency 1, the
alarm, the collector's entry in the table's resource policy; the bundle
check; the System Architecture, Platform, Rule 40 and runbook text for
D-C-1. `cdk synth` only.

## 6. Ownership and declared overlaps

| Unit | Owns |
|---|---|
| P5L | `components/layout/{AppSidebar,UserMenu,CommandMenu}.tsx`, `components/filters/DateRangePicker.tsx`, their tests; `apps/dashboard/package.json` and the lockfile (axe only); the e2e specs that select by these names |
| P5T | `lib/sydney-time.ts`, `lib/format-last-run.ts`, `components/status/SyncStatusBadge.tsx`, their tests, the new structure test; **only the lines that format an instant** in any other component |
| P5S1 | `components/{overview,ranking,departments,teams,services,users}/**`, `components/manage/{TeamUsageContent,TeamSpendPanel}.tsx`, `app/dashboard/{me,team-usage,ranking,departments,teams,services,users}/**`, `app/dashboard/page.tsx`, `components/display/{Panel,SectionBoundary,EmptyState}.tsx`; new `e2e/empty-states.spec.ts` |
| P5S2 | `components/manage/**` (except the two files above), `components/litellm/**`, `components/settings/**`, `components/budget-resets/**`, `components/notifications/**`, `app/dashboard/{manage,settings,account}/**`; adds cases to `e2e/empty-states.spec.ts` after P5S1 lands |
| CL1–CL4 | `apps/collector/**`; `vitest.config.ts` (the `collector` project, CL1; the collector's integration test, CL3); `eslint.config.ts` and `tsconfig` references if the package needs them (CL1); `pnpm-lock.yaml` (CL1); `packages/shared/src/prices/**`, `packages/shared/src/schemas/daily-rollup*.ts`, `packages/shared/src/index.ts` (CL2); `packages/shared/src/usage-type*.ts` and a new `packages/shared/src/cost-explorer-services.ts` (CL4); `docs/guides/testing.md` and `CLAUDE.md` for the fifth project (CL1) |
| CL5 | `infra/lib/collector-stack.ts`, `infra/bin/**`, `infra/lib/foundation-stack.ts` (the resource-policy entry only), `infra/test/**` for the new stack, the specs and guides of D-C-1 |

Overlaps, as notes (adopted run rule 5):

- **P5T and P5S2** edit the same component files; P5T lands first (same
  session queue), and P5S2 does not touch a line that formats an instant.
- **P5T and P5S1** may meet in `TeamUsageContent.tsx`, `TeamSpendPanel.tsx`
  and the My usage content: different lines; the second to land merges
  `main`.
- **P5L and P5T** may both edit `e2e/overview.spec.ts` and
  `e2e/manage-audit.spec.ts` (a selector, a time text): different lines.
- **P5L and CL1** both change `pnpm-lock.yaml` (axe; the collector's
  packages): the second to land merges `main`, runs `pnpm install` and
  commits the result.
- **CL2** changes a shared schema: the full Vitest runs at its gate, and
  the dashboard read type must not change (T-CL14).
- No Phase 5 unit touches `apps/collector`, `packages/shared` or `infra/`;
  no collector unit touches `apps/dashboard`.

## 7. Tests

The ids are written into the spec text by PC0 and the units' spec parts;
tests cite the spec, never this plan. **S** marks a security case.

| Id | Proves |
|---|---|
| T-P5L1 | Each shell control's accessible name begins with its visible text |
| T-P5L2 | Each name still states the purpose (menu, range, search, home) |
| T-P5L3 | axe 4.14, with `label-content-name-mismatch`, is clean on every nav page (e2e; CI) |
| T-P5L4 | Every spec that opens the user menu, picks a preset or opens Search still selects it (listed) |
| T-P5T1 | An instant renders in `Australia/Sydney` with AEDT in summer and AEST in winter, on both sides of each change-over |
| T-P5T2 | A UTC day string is never shifted and keeps its UTC label |
| T-P5T3 | The output is the same under any process time zone |
| T-P5T4 | Each listed surface shows Sydney time with the label; the LiteLLM views are unchanged |
| T-P5T5 | Structure: no file outside the formatter formats an instant |
| T-P5S1 | Per page: one failing section shows its error and Retry; the other sections render |
| T-P5S2 | Retry runs the read again; a new date range clears the error |
| T-P5S3 | Per section class: no rows shows the empty state, not an error, a blank panel or a skeleton |
| T-P5S4 | Never synced is a neutral message (Rule 20.9) |
| T-P5S5 | **S** A scoped caller's empty state is the text of a truly empty list: nothing says that hidden rows exist |
| T-P5S6 | `e2e/empty-states.spec.ts`: the client-fetched pages with empty answers are axe-clean with no horizontal scroll (listed; CI) |
| T-CL1 | **S** The sanitiser replaces every account id consistently, maps emails, and removes bodies and key material |
| T-CL2 | **S** The capture tool issues only the listed read calls, needs an explicit profile and region, and writes only under its output folder |
| T-CL3 | Structure: `src/core/**` imports no AWS SDK |
| T-CL4 | Cost Explorer rows become model, non-model and unclassified cost through `classifyUsageType`; a negative amount is dropped with a warning |
| T-CL5 | The rollup `cost` is the sum of the stored, rounded entries (within 1e-6) |
| T-CL6 | The merge table: yesterday is never token-priced; today uses Cost Explorer per model when it has rows; a non-model row never suppresses a model's fallback |
| T-CL7 | Price entries: valid, duplicate, negative, non-UTC; the lookup takes the greatest `effectiveFrom` not after the hour; a mid-day change splits the day; a gap is `priceMissing`, never `0`; `priceEffectiveFrom` is recorded |
| T-CL8 | The split uses CloudWatch tokens as the denominator and marks every share estimated; a zero denominator and a residual go to `_unattributed` |
| T-CL9 | A recurring-only account gets a rollup; an account with no data gets none; an unregistered account is ignored |
| T-CL10 | UTC days on both sides of midnight: yesterday finalised, today not |
| T-CL11 | `byUser` keys are canonical identities; a non-person name stays raw; untagged usage is `_untagged` |
| T-CL12 | Non-model units and the recurring flag follow the classification rules |
| T-CL13 | The stored schema accepts a missing model cost only with `priceMissing` |
| T-CL14 | The dashboard's read type and every existing dashboard test are unchanged by the schema change |
| T-CL15 | Some accounts fail: the others are written and the status is `partial` with one error per failed account; all fail: `error` |
| T-CL16 | `nextScheduledAt` is the next UTC hour |
| T-CL17 | **S** The sink validates each item, writes 25 a batch, retries unprocessed items a bounded number of times and writes only `ACCT#*` and `SYSTEM` keys (DynamoDB Local) |
| T-CL18 | **S** Warnings carry a usage type and an account id only; no environment value or credential reaches a log |
| T-CL19 | **S** Configuration is validated at start; a region other than `COLLECTOR_REGION` is refused |
| T-CL20 | A local run writes rollups that the dashboard's read functions parse |
| T-CL21 | The Cost Explorer adapter reads the captured answer, follows the page token, asks for usage records only and uses the `us-east-1` endpoint |
| T-CL22 | The CloudWatch adapter reads the captured answer into hourly tokens per model and follows pagination |
| T-CL23 | The CloudTrail adapter starts a query, polls to the end with an injected wait, fails the run cleanly on a timeout, and reads the identity and the event names found by G1 and G3 |
| T-CL24 | A profile ARN resolves to its model once per run; an unresolvable ARN is `other` with the ARN kept |
| T-CL25 | The service name comes from the event's tags, then the resource's tags, then `_untagged` |
| T-CL26 | Every captured usage-type string classifies as recorded in the table |
| T-CL27 | **S** No fixture holds a real account id, an email outside `example.com`, a key or a prompt or response body |
| T-CL28 | **S** The collector role has exactly the listed actions and may write only `ACCT#*` and `SYSTEM` and read `ACCT#*` |
| T-CL29 | The stack has an hourly schedule, reserved concurrency 1, a 5-minute timeout, the failure alarm, and no static key |
| T-CL30 | The built bundle contains the shared package's code |

## 8. Orchestration

- Queues: the coordinator PC0; `litellm_worker` P5L then P5S1;
  `improvements_worker` P5T then P5S2; `bedrock_worker` CL1 to CL5.
- With two builders at once (the coordinator's default): CL1 and P5L
  first, then P5T, so each of the user's two lines moves from the start.
- **The user's capture** sits between CL1 and CL4 and needs a day for Cost
  Explorer; CL2 and CL3 do not wait for it.
- Every worker runs its unit as a small workflow (the user's opt-in typed
  in the session); the designs are `workflow-<session>.md`. At most 9
  agents run at once across the three sessions.
- E2E: specs are written and checked with `--list`; **CI is the e2e
  gate** (user, 2026-11-30). Each unit runs the full Vitest once at its
  final commit.
- Usage: 5-hour caution 80 %, freeze 90 %; weekly caution 85 %, freeze
  95 %. P5S1, P5S2, CL2 and CL4 are the large units; P5L, CL1 and CL5 are
  small.

## 9. Guards and out of scope

- Nothing is deployed, no AWS resource is created or changed by an agent,
  and no agent runs a command against AWS: the capture is the user's
  action with the user's credentials.
- No real account id, credential, email or payload is committed.
- The collector never reads identity, access, governance or audit items.
- No test, permission or accessibility check is weakened; the axe floor
  (serious and critical) stays.
- **Not in this round:** the rest of Phase 5 (the full accessibility audit
  beyond 2.5.3, the responsive visual checks, reduced motion, the command
  menu data, the e2e journeys, the PERF units), L7, L8, TC1, TS1, TS2;
  unit PM1 (the "price missing" display); the production price entries;
  the *Refresh now* button; the OpenTelemetry provider; any change to the
  simulator; the deploy and everything in §10 marked "later".

## 10. The user's AWS steps

The full list with commands is `temp/planner/phase5-6/aws-steps.md`.

Now, for this round (sandbox account only):

1. Sign in to the sandbox account with SSO and confirm the simulator
   stack is deployed; deploy it from GitHub Actions if it is not.
2. Run the simulator on **two UTC days** (the run workflow, 50 calls,
   guardrail ratio 0.2), so "yesterday" and "today" both hold data.
3. Wait 24 hours after the first run for Cost Explorer.
4. When CL1 is on `main`: run the capture tool with the sandbox profile,
   read the sanitised output, and tell the coordinator it is there.
5. Answer Q-56-1 to Q-56-5.
6. Read the Sydney list prices for the models in use from the Bedrock
   pricing page (D-C-6), when asked.

Later, before the collector can run for real (not this round): the
observability account; CloudWatch cross-account observability; the
organisation trail, the delegated administrator and the CloudTrail Lake
event data store (with Bedrock data events if G1 says so); the
`CostExplorerReadRole` stack in the management account; the GitHub OIDC
deploy role; the deploy of `CollectorStack`; the account registry in
Settings.

## 11. Goal lines

One per unit, typed in a fresh worker session after the brief is placed:

`/goal <UNIT> of docs/plans/20261201_phase5_polish_phase6_collector.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` one of P5L, P5S1 (`litellm_worker`); P5T, P5S2
(`improvements_worker`); CL1, CL2, CL3, CL4, CL5 (`bedrock_worker`).
