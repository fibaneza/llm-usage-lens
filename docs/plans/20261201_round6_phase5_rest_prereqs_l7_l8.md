# Run plan — Round 6: the rest of Phase 5, the collector's deploy prerequisites, L7 and L8 (units PD0, PERF-1b, PM1, PR1, CL6, L7, L8, P5C, P5A, P5R, P5J, P5W)

Planner, 2026-12-01. Package: `temp/planner/round6/`. This plan is executed
by the coordinator and three workers; the planner builds nothing.

## 1. The ask

The user, 2026-12-01: "Plan the next round from what is still open: the
rest of Phase 5 (accessibility audit, responsive checks at
375/768/1024/1440, CommandMenu with real data, the Playwright journeys, the
compact-workspace Slice B), the collector deploy prerequisites PM1 (Sydney
price entries) and PERF-1b (account registry index), and LiteLLM L7 key
requests and L8 finance statement. Fit the units to improvements_worker
now, litellm_worker after P5S1, and bedrock_worker after CL4/CL5. Respect
weekly usage at 49%."

## 2. What the repository shows (read on `main` at `dd707000`; nothing run)

**The deploy prerequisites** (implementation-phases — Phase 6 *Tasks* →
Deploy, *Prerequisite*). They are three things, not two:

- **PM1** is the dashboard showing "price missing" instead of `$0.00`
  for a model entry with `priceMissing` (Data Model — *Price fields in the
  schema*: "Until unit PM1 shows … the collector must not go live"). No
  dashboard file reads `priceMissing` today.
- **The Sydney price entries** are a separate item:
  `packages/shared/src/prices/bedrock-ap-southeast-2.ts` ships with no
  production entry, because "an agent never invents a price" (System
  Architecture — *Price table (effective-dated)*). This plan names it
  **PR1**.
- **PERF-1b** (Data Model — *Access Patterns*): `AccountMeta` on GSI1
  partition `ACCOUNTS`, a backfill script, a dual read until the marker
  `SYSTEM` / `MIGRATION#ACCOUNT_REGISTRY` exists. Today
  `apps/dashboard/lib/data/account-meta.ts` and
  `apps/collector/src/sinks/account-registry.ts` both `Scan`. The
  collector's switch to `Query` is a second, small unit (**CL6**), because
  two sessions own the two packages. PERF-0 (the call-budget helper) has
  not run, and the PERF units wait for the user: PERF-1b alone needs a
  dated Rule 30 exception, which the ask gives.

**L7 and L8** have two lines each in implementation-phases and a few rows
in the LiteLLM spec (allowlist row, `KeyRequest` item, routes, *L7
parameters*). L8 points at `docs/plans/shared-contracts.md` §9. Both need
their spec sections before a test can cite them. Unit M4 (*Budget reset
requests*; `lib/data/budget-reset-requests.ts`,
`app/api/budget-reset-requests/**`, `lib/data/notifications.ts`) is the
built pattern L7 follows. `lib/csv.ts` and `lib/litellm/combined.ts` exist
for L8. One conflict: §9 gives leads the statement, including Bedrock
cost, while the user's decision of 2026-11-17 took the Bedrock cost view
away from leads (Q-R6-3).

**The rest of Phase 5** (implementation-phases — Phase 5 *Tasks*):

- Accessibility audit and responsive testing are open. `e2e/accessibility.spec.ts`
  (9 tests) holds the serious-and-critical floor; `e2e/responsive.spec.ts`
  (26 tests) already proves "no horizontal scroll" and says "Chart resizing
  and touch-target sizes remain Phase 5 checks". Reduced motion is checked
  only in `e2e/litellm-a11y.spec.ts`.
- `components/layout/CommandMenu.tsx` searches the navigation only.
- The journeys named by the spec are partly covered by page specs
  (overview 9, ranking 14, departments 9, department-detail 8, settings
  12, date-range 5); none follows a person across pages.
- **Compact workspace, Slice B is built**: every B1 and B2 sub-item is
  ticked. What is open is the parent boxes, the Slice A *Verify* line and
  the user's validation in person. The unit is a close-out, not a build.

**Sessions.** `improvements_worker` is free. `litellm_worker` runs P5S1.
`bedrock_worker` waits for the user's capture (CL4), then CL5.

## 3. Decisions and questions

**The user's direction (2026-12-01).** The eleven items run as this round,
PERF-1b ahead of the other PERF units, in parallel with L7 and L8. PD0
records it as a dated Rule 30 exception.

**Agent decisions** (each with its reason in the spec text,
`spec-changes.md`):

| Id | Decision |
|---|---|
| D-R6-1 | The Sydney price entries are their own unit, PR1; PM1 keeps the meaning the spec gives it |
| D-R6-2 | PERF-1b is the dashboard side; CL6 is the collector's read and its IAM |
| D-R6-3 | L7 follows M4: a request writes nothing to LiteLLM; the key is generated only at the requester's reveal; a state `revealing` makes the reveal single-use and fail-closed |
| D-R6-4 | L8: one row per team, subtotals per department, one total; absent figures are empty cells; LiteLLM down never fails the download |
| PM-D1–5 | "Price missing" on a cell, "incomplete" on a sum, a gap on a chart; the API carries the flag |
| P5C-D1–5 | `CommandMenu` reads the pages' own list routes on first open; no new route |
| D-R6-5 | P5A, P5R, P5J and P5W each start with a written inventory; P5W lands only after the user's validation |
| D-R6-6 | PR1's generator reads a downloaded file and makes no network call |

**Questions for the user** (the default applies until answered):

- **Q-R6-1 — local browser runs for the audit units.** P5A, P5R and P5J
  are browser work, and the direction of 2026-11-30 is "no local e2e".
  Without local runs they write specs blind and CI finds the failures one
  push at a time. Recommended: **allow each of the three units to run its
  own new or edited spec files locally, each alone, inside the lock**
  (as Q-56-5 allowed for P5L). Default: **no**, CI only.
  **Answered by the user, 2026-12-01: "Yes, allow".** P5A, P5R and P5J
  may run their own new or edited spec files locally, each alone, inside
  the lock. Every other unit stays on `--list` and CI.
- **Q-R6-2 — who approves a key request (L7).** Proposed: the callers of
  "generate a member key" on that team: a lead in scope,
  `internal-org-admin`, `internal-admin`; never the requester. Default:
  **yes**.
- **Q-R6-3 — the statement for leads (L8).** The contract gives a lead
  the statement of its teams; the decision of 2026-11-17 shows a lead no
  AWS-billed cost. Default: **a lead's statement holds the
  LiteLLM-reported figures of its teams only**; `internal-org-admin` may
  download the whole statement, as `internal-admin` and
  `internal-auditor` do. The alternative is no statement for leads.
- **Q-R6-4 — the price numbers (PR1).** Not a choice: the user downloads
  the public price file, and confirms every number the generator prints
  before PR1 is merged (§10).

## 4. Units

| Unit | What | Session | Branch | After | Tier | Size |
|---|---|---|---|---|---|---|
| PD0 | The spec text (`spec-changes.md` Part A), the README row | the coordinator | `docs/round6-spec` | — | — | docs |
| PERF-1b | Account registry index, dashboard side | `improvements_worker` | `feature/phase-5-perf-1b-account-index` | PD0 | 1 | medium |
| PM1 | "Price missing" instead of `$0.00` | `litellm_worker` | `feature/price-missing-marker` | PD0, P5S1 landed | 1 | medium |
| PR1 | Sydney price entries and their generator | `bedrock_worker` | `feature/phase-6-sydney-prices` | PD0, CL4 landed | 1 | small |
| CL6 | The collector reads the registry by `Query` | `bedrock_worker` | `feature/phase-6-collector-registry-query` | PERF-1b and CL5 landed | 1 | small |
| L8 | Monthly statement | `improvements_worker` | `feature/phase-l8-finance-statement` | PD0 | 2 | medium |
| L7 | Key requests | `litellm_worker` | `feature/phase-l7-litellm-key-requests` | PD0 | 2 | large |
| P5C | `CommandMenu` with real data | `improvements_worker` | `feature/phase-5-command-menu-data` | PD0 | 3 | small to medium |
| P5A | Accessibility audit | `litellm_worker` | `feature/phase-5-accessibility-audit` | PD0, P5S1; not while P5C is active on `CommandMenu` | 3 | medium to large |
| P5R | Responsive checks and reduced motion | `litellm_worker` | `feature/phase-5-responsive-checks` | P5A landed | 3 | medium |
| P5J | The Playwright journeys | `improvements_worker` | `test/phase-5-journeys` | P5C landed | 3 | medium, tests only |
| P5W | Compact workspace close-out | `improvements_worker` | `chore/phase-5-compact-workspace-close` | P5A and P5R landed; the user's validation | 3 | small |

## 5. Deliverables

- **PERF-1b.** GSI1 keys on every account write; the dual read
  (`Query` with the marker, `Scan` without); `scripts/backfill-account-registry.ts`
  (idempotent, local by default); `scripts/create-table.ts` and the seeds;
  the runbook step. T-P1B1–T-P1B6.
- **PM1.** An inventory of every consumer of a model's cost; the flag and
  the count in the aggregation functions and their routes; the cell, sum
  and chart treatments; fixtures only, no seed change. T-PM1–T-PM6; Part B.
- **PR1.** `scripts/generate-bedrock-prices.ts` and its fixture; the
  entries in `packages/shared/src/prices/bedrock-ap-southeast-2.ts` as the
  user confirmed them; the monthly upkeep step. T-PR1–T-PR4; Part C.
- **CL6.** `AccountRegistry` by `Query`; the marker check; the
  `CollectorStack` grant without `Scan`. T-CL31–T-CL33; Part C.
- **L8.** `GET /api/finance/statement`, its data module, the registry
  entry, the audit action, the control on Management → Team. T-L8-1–T-L8-8.
- **L7.** The `KeyRequest` item and data module, the five routes and their
  registry entries, the operations and toggles, the ceiling setting, the
  notifications, the UI on *My usage* and Team → Keys. T-L7-1–T-L7-10.
- **P5C.** The menu's groups, links, limits and states. T-P5C1–T-P5C6.
- **P5A.** The inventory, the tests T-P5A1–T-P5A7, the fixes.
- **P5R.** The tests T-P5R1–T-P5R5 and the fixes.
- **P5J.** Six journey specs and the coverage table. T-P5J1–T-P5J7.
- **P5W.** The bullet-to-code table, the fixes, the ticked boxes.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| PERF-1b | `apps/dashboard/lib/data/account-meta.ts` and its two tests; `app/api/accounts/**` only where a write builds keys; `packages/shared` only the `AccountMeta` key helpers; `scripts/create-table.ts`, `scripts/lib/{run-seed,seed-data,seed-writer}.ts` and tests; new `scripts/backfill-account-registry.ts` and test; `docs/guides/operations.md` (one step) |
| PM1 | The files its inventory lists: the functions under `lib/aggregate/**` and `lib/data/**` that sum model cost, their Route Handlers, the cost cells, KPI cards and charts on the Usage pages (`components/overview/**`, `components/teams/**`, `components/departments/**`, `components/services/**`, `components/users/**`, `components/ranking/**`, `components/charts/**`); `e2e/overview.spec.ts`, `e2e/teams.spec.ts` |
| PR1 | New `scripts/generate-bedrock-prices.ts`, its test and fixture; `packages/shared/src/prices/bedrock-ap-southeast-2.ts` and its test; `docs/guides/aws-infrastructure.md` (one step) |
| CL6 | `apps/collector/src/sinks/account-registry.ts` and its test; `apps/collector/src/handler.ts` only for the marker stop; the collector stack file CL5 adds under `infra/` and its test |
| L8 | New `app/api/finance/statement/**`; new `lib/data/finance-statement.ts` and test; `lib/csv.ts` only if a guard is missing; `test/route-registry.ts` (one entry); `lib/data/access/audit*.ts` (one action); a new component in `components/manage/` placed by `components/manage/TeamListHeader.tsx`; `e2e/manage-team.spec.ts` |
| L7 | New `app/api/litellm/key-requests/**`; new `lib/data/key-requests.ts` and tests; `lib/litellm/{operations,allowlist,operation-settings}.ts` and tests; `packages/shared/src/schemas/` (the LiteLLM schemas: the request, the ceiling); `lib/data/notifications*.ts` (new kinds); `test/route-registry.ts` (five entries); `components/litellm/MyUsageSection.tsx` and new files beside it; `components/litellm/team/KeysPanel.tsx` and new files beside it; the Settings → LiteLLM guardrail panel for the ceiling; new `e2e/litellm-key-request.spec.ts` |
| P5C | `components/layout/CommandMenu.tsx` and its test; a new hook beside it; `e2e/sidebar.spec.ts` or a new `e2e/command-menu.spec.ts` |
| P5A | `e2e/accessibility.spec.ts`, `e2e/litellm-a11y.spec.ts`; a new token-contrast unit test; a new structure test for focus rings; `app/globals.css` (tokens, focus); the component lines its findings name |
| P5R | `e2e/responsive.spec.ts`, `e2e/support-animations.spec.ts`; the component lines its findings name |
| P5J | New `e2e/journey-*.spec.ts` only; a defect it finds goes to the coordinator as a `fix/` unit |
| P5W | implementation-phases (the compact-workspace boxes); the component lines its table names |

**Overlaps and how the order removes them.**

- `test/route-registry.ts` and the audit action list: L8 and L7 each
  append lines (shared append-only, coordinator §2a).
- L8 (one control on Management → Team) and P5A/P5R (lines in many
  components): the second to land merges `main`.
- P5C owns `CommandMenu.tsx`; P5A does not edit it until P5C has landed.
- PM1 waits for P5S1 (the same Usage components).
- P5A before P5R in one session: both edit component lines.
- P5J after P5C, so the journeys can use the menu; P5W after P5A and P5R.
- CL6 and PERF-1b share no file; CL6 needs PERF-1b's keys on `main`.
- PR1 and PM1 share nothing. PR1 edits `packages/shared/src/prices/`,
  L7 edits `packages/shared/src/schemas/`.

## 7. Tests

The ids and what each proves are in the spec text (`spec-changes.md`).

| Tests | Layer |
|---|---|
| T-P1B1–T-P1B5 | Integration, DynamoDB Local. T-P1B6: the full Vitest |
| T-PM1 | Unit. T-PM2: integration, one case per route of the inventory. T-PM3–T-PM5: component. T-PM6: E2E |
| T-PR1–T-PR3 | Unit (`scripts/` and `packages/shared`). T-PR4: the collector project |
| T-CL31, T-CL32 | The collector project (integration for the registry). T-CL33: the infra project |
| T-L7-1–T-L7-8 | Integration; T-L7-1 is a security table and stays complete; the route-contract suite takes the five routes from the registry. T-L7-9: component. T-L7-10: E2E |
| T-L8-1–T-L8-7 | Integration. T-L8-8: component and E2E |
| T-P5C1–T-P5C5 | Component. T-P5C6: E2E |
| T-P5A1, T-P5A4 | Unit and structure. T-P5A2, T-P5A3, T-P5A5, T-P5A6: E2E. T-P5A7: the inventory file |
| T-P5R1–T-P5R5 | E2E |
| T-P5J1–T-P5J6 | E2E. T-P5J7: the coverage table |

## 8. Orchestration

**Queues.**

- the coordinator: **PD0**, then the landings.
- `improvements_worker` (free now): **PERF-1b → L8 → P5C → P5J → P5W**
- `litellm_worker` (after P5S1): **PM1 → L7 → P5A → P5R**
- `bedrock_worker` (after CL4 and CL5): **PR1 → CL6**. PR1 may start as
  soon as CL4 has landed, before CL5.

**Weekly usage.** The week stands at **49 %**; caution is 85 %, freeze
95 %. There is no measured figure per unit. An assumption, to be replaced
by the coordinator's meter: about 15 units have landed since the reset, so
a unit costs about 3 points (a large one 5, a small one 2).

| What | Points (assumed) | Running total |
|---|---|---|
| Now | — | 49 % |
| In flight: P5S1, CL4, CL5 | 9 | 58 % |
| Tier 1: PERF-1b, PM1, PR1, CL6 | 10 | 68 % |
| Tier 2: L8, L7 | 8 | 76 % |
| Tier 3: P5C, P5A, P5R, P5J, P5W | 13 | 89 % |

So tiers 1 and 2 fit this week and tier 3 does not fit whole.

- **Start rule.** A tier 1 or tier 2 unit starts only while the week is
  **below 80 %**. A tier 3 unit starts only while it is **below 75 %**.
  From 85 % nothing new starts (the standing caution). What has not
  started waits for the weekly reset; no unit is cut.
- **Order inside a queue follows the tiers**, as listed above; a session
  whose next unit is tier 3 and may not start goes idle.
- The 5-hour tiers are unchanged: caution 80 %, freeze 90 %.

**Workflows.** Each worker runs its unit as a workflow (the user's opt-in
typed in the session): `workflow-improvements_worker.md`,
`workflow-litellm_worker.md`, `workflow-bedrock_worker.md`. Tests first
(Rule 70) in every unit.

**Reviews** (one per unit, Rule 70.12): L7 and L8 with security scope;
PERF-1b and CL6 with security scope for the read path and the IAM grant;
the UI reviewer for PM1, L7, L8, P5C, P5A, P5R; `spec-guardian` for PD0
and for P5W.

**E2E.** Specs are written and checked with `--list`; CI is the e2e gate
(user, 2026-11-30). Exception (user, 2026-12-01, Q-R6-1: "Yes, allow"):
P5A, P5R and P5J run their own new or edited spec files locally, each
alone, inside the lock; no other spec and no full e2e run. Each unit
runs the full Vitest once at its final commit.

## 9. Guards and out of scope

- No deploy, no AWS call, no command against a deployed table. The
  backfill script refuses a non-local endpoint without its explicit flag,
  and running it on a deployed table is the user's action.
- No price is invented, rounded or carried over from another region.
- L7: the key value never reaches an item, an audit record, a log, a span
  or an approver. No toggle default changes; `requestKey` stays off.
- L8: no new figure is computed; the combined rules are used unchanged.
- No permission widens beyond the rows in `spec-changes.md` A5; Q-R6-2
  and Q-R6-3 are the user's.
- P5A: no axe rule is disabled and the floor is not lowered.
- Not in this round: the deploy and *One-Time AWS Setup*; PERF-0, PERF-1,
  PERF-2, PERF-3, PERF-4; the *Refresh now* button; Phase 4.9b; a dark
  theme; server-side search for the menu; statements as PDF or by email.
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Q-R6-1 is answered (yes). Answer Q-R6-2 and Q-R6-3 (§3), or let the
   defaults stand.
3. Per worker session: the workflow opt-in and the `/goal` line (§11).
4. Push `main` after each landing; CI is the e2e gate.
5. **For PR1** (after the capture of CL4): download the public AWS Price
   List file for Amazon Bedrock (no credentials are needed; the brief
   gives the exact location to the worker, who tells you), put it under
   `temp/prices/`, and confirm each number the generator prints against
   the AWS pricing page before the unit is merged.
6. **For P5W**: look at the app at 375, 768, 1024 and 1440 and say whether
   the compact workspace is accepted.
7. Later, with the deploy: run the registry backfill on the deployed
   table (the runbook step PERF-1b adds), before the collector's first
   live run.

## 11. Goal lines

`/goal <UNIT> of docs/plans/20261201_round6_phase5_rest_prereqs_l7_l8.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` PERF-1b, L8, P5C, P5J or P5W (`improvements_worker`); PM1,
L7, P5A or P5R (`litellm_worker`); PR1 or CL6 (`bedrock_worker`).
