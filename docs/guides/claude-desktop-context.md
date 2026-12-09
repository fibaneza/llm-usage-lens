# Claude Desktop context — LLM Usage Lens

Project context for a Claude Desktop project (or any session that does not
auto-load `CLAUDE.md`). Paste **Part A** into the project's instructions; keep
Part B as a reference file in the project or read it from the repo.

The repo stays the source of truth: [`CLAUDE.md`](../../CLAUDE.md), Rules
`00`–`70` in [`.claude/rules/`](../../.claude/rules/), the specs in
[`docs/specs/`](../specs/) and the role prompts in
[`.claude/prompts/`](../../.claude/prompts/). Where this file and one of
those differ, they win (Rule 00.2) and this file is the one to fix.

Snapshot date: **2026-12-09**, `main` at `b186a0b`.

---

## Part A — paste block (project instructions)

```text
PROJECT: llm-usage-lens (github.com/fibaneza/llm-usage-lens), pnpm monorepo.
- apps/dashboard: Next.js 16 App Router, React 19, TS strict, Tailwind v4,
  shadcn/ui, TanStack Query/Table, Recharts, nuqs, Zod v4, Auth.js v5
  (Entra ID), DynamoDB single table (DynamoDB Local in dev).
- apps/collector: AWS Lambda collector (Phase 6), code only, never deployed by Claude.
- packages/shared: Zod schemas, model normalisation, price table.
- infra: AWS CDK (ECS Fargate dashboard; CollectorStack from CL5). synth only.
- Node 24.22.x, pnpm 11. Tests: Vitest (5 projects) + Playwright headless.

SOURCE OF TRUTH: docs/specs/** > .claude/rules/** > plans > prompts > this text.
Read docs/specs/2026-05-15-implementation-phases.md before any unit; cite the
spec section for non-trivial decisions; if spec and code disagree, raise it.

HOW WORK RUNS
- One unit = one branch = one squash commit (Rule 30.4). Branch from main in a
  worktree under .claude/worktrees/<slug>. Conventional Commits,
  e.g. "feat(collector): cl5 - collector stack synth".
- Every unit goes tests first: tdd-test-engineer (red) -> typescript-developer
  (green) -> one review (quality-reviewer on opus; + playwright-ui-reviewer if
  UI changed; + spec-guardian if specs/rules changed). Agents never commit.
- Run units as a workflow (build -> test -> fix -> gate) when the user opts in
  for that run in their own words.
- Branch gate: pnpm typecheck, pnpm lint, pnpm format:check,
  pnpm exec vitest run --changed $(git merge-base main HEAD), the two structure
  suites, targeted e2e only when UI changed. Full suite runs in CI.

PARALLEL AGENTS
- Hard ceiling: 80 agents running at once, summed across ALL sessions,
  review agents included. It is a ceiling, not a target.
- Defaults: 2 per worker without a workflow; 6-10 per session in a fan-out
  build; total across sessions normally <= 24. Go above 40 only for
  read-only, independent fan-out (audits, per-page sweeps, research).
- Fan out only when the pieces share no files, each has its own pass/fail
  check, and there are >= 3 of them. Otherwise run sequentially.
- Every dispatch names its model: sonnet for code/tests, opus for
  design/review, haiku for gate re-runs and summaries.

STOP RULES (always)
- Usage, 5-hour window: >= 80% halve concurrency, skip optional work;
  >= 90% freeze: start no agent, WIP-commit on the topic branch, write the
  resume checklist, stop. No review fan-out at >= 93%.
  Weekly window: caution 85%, freeze 95%. The stricter window wins.
- Before budget runs out: WIP commit on the topic branch
  ("chore: wip <unit> - <state>") + resume checklist in
  temp/run-<slug>/state.md (and in the reply to the user).
- Never: push or commit to main, force-push, reset --hard, --no-verify,
  deploy, aws delete-*, commit temp/ or secrets or a real AWS account ID,
  weaken/skip a test, edit files another unit owns.
- Retry caps: review loop 3 rounds then hand blockers to the user; escalate
  haiku->sonnet->opus after 2 failures; the same failing command 5 times ->
  stop and ask; a push 4 tries with backoff.
- Stop and ask the user for: anything irreversible, deploys, pushing main,
  production config, who-may-do-what (roles/permissions), weakening a
  control, legal/privacy wording, starting PERF-0..4, numbers for PR1,
  a file outside the unit's ownership, a spec conflict.

STATUS (2026-12-09): Rounds 1-6 landed except PR1, CL6. CI on main green.
Next: PR #120 (spec checkboxes) -> CL5 CollectorStack synth -> CL4 (blocked
on user's simulator capture) -> PR1 Sydney prices (after CL4, user confirms
numbers) -> CL6 registry Query (after CL5) -> PERF-0..4 (wait for user's go)
-> AWS set-up and deploy (user's actions, last).
```

---

## Part B — reference

### 1. What the project is

```mermaid
flowchart LR
  subgraph AWS["AWS (ap-southeast-2)"]
    CW[CloudWatch / CloudTrail] --> COL[Lambda collector<br/>apps/collector]
    CE[Cost Explorer<br/>us-east-1 only] --> COL
    COL --> DDB[(DynamoDB<br/>single table)]
    DDB --> APP[Next.js dashboard<br/>ECS Fargate]
  end
  ENTRA[Entra ID] -->|Auth.js v5| APP
  LLM[LiteLLM gateway] -->|server-only, allowlisted| APP
  USER((User)) --> APP
```

| Path | What | Spec |
|---|---|---|
| `apps/dashboard` | 9 usage pages, Management (Users, Team, LiteLLM, Audit), Settings | Design System, Data Model, Access Control, LiteLLM |
| `apps/collector` | Hourly Lambda: sources → rollups → DynamoDB | System Architecture, Data Model |
| `packages/shared` | Zod schemas, `models.ts`, `usage-type.ts`, price table, region | Data Model |
| `infra` | CDK: FoundationStack, DashboardServiceStack (CollectorStack from CL5) | Platform |
| `tools/bedrock-simulator` | Standalone harness, not in the workspace, not phase-bound | Bedrock Simulator |

Non-negotiables that bite most often (rule numbers for lookup):

- **Server-only boundary (Rule 10).** `lib/data/**` and `lib/litellm/**`
  start with `import "server-only"`. No AWS SDK in a client component.
- **Route Handlers (Rules 10, 60.23).** Session check → `401`; permission →
  `403` *before* parsing; Zod → `400`; `{ data }` / `{ error: { code,
  message } }`; `Cache-Control: private, no-store`. A new route registers in
  `apps/dashboard/test/route-registry.ts`; the shared contract suite tests
  the cross-cutting cases.
- **Data (Rule 20).** UTC day buckets, USD only, model-first rollups,
  per-user cost is an estimate (`costEstimated: true`), instants shown in
  `Australia/Sydney` through `lib/sydney-time.ts`.
- **UI (Rule 40).** Light mode only, no raw hex, Recharts lazy-loaded, every
  section in its own `Suspense` + `ErrorBoundary`.
- **Tests (Rule 60.24a).** One layer per behaviour; every case cites a spec
  section, rule or threat item (`T…`, `LT…`) or decision id (`LD20`,
  `AT-D1`, `RV-D5`…). Security tables stay complete.

### 2. Commands you will use

| Purpose | Command |
|---|---|
| DynamoDB Local | `docker compose -f .devcontainer/docker-compose.yml up -d dynamodb-local && pnpm db:create-table && pnpm db:seed` |
| Branch gate | `pnpm typecheck && pnpm lint && pnpm format:check && pnpm exec vitest run --changed $(git merge-base main HEAD)` |
| Structure suites | `pnpm exec vitest run apps/dashboard/lib/data/access/structure.test.ts apps/dashboard/lib/litellm/structure.test.ts` |
| One e2e spec | `pnpm test:e2e <spec>` (no `--`) |
| CDK synth (never deploys) | `pnpm --filter @llm-usage-lens/infra synth` |
| Full local gate | `pnpm check` (CI runs it anyway) |

**Results, not logs** (Rule 70.12): redirect every run to a file and read
only the exit code, the `Test Files` / `Tests` lines and the failing names.

### 3. Workflows — repeatable procedures

#### 3.1 The unit lifecycle

```mermaid
flowchart TD
  A[Pick next unit<br/>/phase-status] --> B{Dependencies<br/>on main?}
  B -- no --> STOP1[Stop: report what it waits for]
  B -- yes --> C[Worktree + branch from main]
  C --> D[tdd-test-engineer: failing tests<br/>sonnet]
  D --> E[typescript-developer: green<br/>sonnet]
  E --> F[Branch gate]
  F -- red --> E
  F -- green --> G[Merge main, re-gate impacted]
  G --> H[Review: quality-reviewer opus<br/>+ UI / spec reviewers if needed]
  H -- REQUEST CHANGES<br/>round < 3 --> D
  H -- round 3 failed --> STOP2[Stop: hand blockers to user]
  H -- APPROVE --> I[Squash commit / draft PR]
  I --> J[User pushes main → CI]
  J -- red --> K[fix/ branch, same loop]
```

#### 3.2 Procedure: a dashboard feature or fix

1. `/phase-status`; confirm the unit is next and its dependencies landed.
2. Read the unit's section in implementation-phases, its spec and the rules
   for the area (Rule 00 reading order).
3. `git worktree add .claude/worktrees/<slug> -b feature/<unit>-<slug> main`.
4. `/build-feature <description>` — runs red → green → review (Rule 70).
5. New route? `/new-route`, then register it in `test/route-registry.ts`.
   New data access? `/new-data-access`. New component? `/new-component`.
6. Ready self-check (Rule 70.12): gate counts from the final commit after the
   last `main` merge; specs updated where behaviour changed; decisions
   recorded in the spec; checkboxes match what was built; diff holds only
   owned files; test delta reported.
7. Commit: `feat(dashboard): <unit> - <summary>`; hand over.

#### 3.3 Procedure: a collector unit (CL4–CL6)

1. Same steps 1–3; branch `feature/<unit>-<slug>`.
2. Work against captured simulator data and DynamoDB Local only
   (Rule 30.5 amendment). No AWS credentials, no deploy.
3. CL5: `pnpm --filter @llm-usage-lens/infra synth` + `pnpm test:infra` are
   the evidence. `cdk deploy` and `sam deploy` are the user's.
4. Region is `COLLECTOR_REGION` from `packages/shared/src/region.ts`; only
   the Cost Explorer client uses `us-east-1` (Rule 50.7).

#### 3.4 Procedure: docs or spec housekeeping

1. Branch `docs/<slug>`; no TDD loop (Rule 70 — *When to use*).
2. For each changed statement, grep `docs/specs/**` and `.claude/rules/**`
   for the old wording and update or mark it superseded with date + reason.
3. Tick only what CI on `main` has proved. `spec-guardian` reviews.

#### 3.5 Procedure: CI is red on `main`

1. Read the failing job's names and counts only.
2. Reproduce the single failing file locally.
3. `fix/<slug>` branch, the normal loop. Never skip, quarantine or weaken
   the test to get green.

### 4. Parallel multi-agent execution

#### 4.1 The budget

| Level | Value |
|---|---|
| Hard ceiling | **80 agents running at once, summed across every session**, review agents included (user, 2026-11-18) |
| Worker without a workflow | 2 |
| Session in a fan-out build | 6–10 (plan default 10) |
| Normal total across sessions | ≤ 24 |
| Caution tier (≥ 80 % 5-hour / ≥ 85 % weekly) | half of the above |
| Freeze (≥ 90 % 5-hour / ≥ 95 % weekly) | 0 new agents |

The coordinator owns the ledger (`temp/coordinator/state.md`): each
session's allocation, agents running, pool free = 80 − Σ allocations.
Allocations never sum above 80.

#### 4.2 Why the default is far below 80

80 is affordable as a burst, rarely as a habit. For this repo:

- **The remaining backlog is sequential.** CL5 → CL6, CL4 → PR1, and the
  PERF units each touch one area. A unit with one test file and one source
  file gains nothing from ten agents.
- **The real bottlenecks are shared.** One DynamoDB Local, one e2e port and
  the e2e lock, one review per unit, and one 5-hour usage window. More
  agents queue behind them and burn the window while they wait.
- **Merge cost grows faster than speed.** Parallel builders that touch
  shared append-only files (`env.ts`, `keys.ts`, the spec) produce conflicts
  and count-test churn the coordinator has to resolve serially.
- **Reviews are the gate, not the build.** Doubling build agents does not
  shorten the opus review; it only produces more to review.

Use the upper range when work is **read-only or embarrassingly parallel**:
a per-page accessibility sweep, a spec-consistency audit across many files,
research across many docs, or many independent route scaffolds each with
its own test.

#### 4.3 When to fan out

```mermaid
flowchart TD
  S[Candidate task] --> Q1{≥ 3 independent<br/>pieces?}
  Q1 -- no --> SEQ[Sequential, 1–2 agents]
  Q1 -- yes --> Q2{Disjoint files?<br/>no shared non-append file}
  Q2 -- no --> SEQ
  Q2 -- yes --> Q3{Each piece has its own<br/>pass/fail check?}
  Q3 -- no --> SEQ
  Q3 -- yes --> Q4{Usage below caution<br/>and pool has room?}
  Q4 -- no --> SMALL[Fan out at half width]
  Q4 -- yes --> FAN[Fan out: one agent per piece,<br/>width ≤ allocation]
```

#### 4.4 Fan-out rules

- **Ownership first.** Each agent gets an explicit file list. A file outside
  it stops that edit and is reported as `overlap`.
- **Shared append-only files** (`env.ts`, `.env.example`, root
  `package.json` scripts, `pnpm-lock.yaml`, `packages/shared/src/index.ts`,
  `schemas/access-control.ts`, `schemas/api.ts`, `lib/api/respond.ts`,
  `lib/data/access/keys.ts`, `infra/lib/dashboard-service/task.ts`, the
  implementation-phases spec): append your own lines only, never reorder.
- **One writer per file at a time.** Two agents never edit the same file in
  the same wave.
- **The e2e lock is single-holder.** Only one session runs Playwright at a
  time.
- **Fan out building, never gating.** All pieces merge back into the
  unit's one branch; the unit gets one review and one squash commit.
- **Brief like a peer.** Each dispatch says: goal, owned files, the test
  that proves it, the model, "results not logs", and "do not commit".

#### 4.5 Example: per-page sweep

```text
Unit: P5x section empty-state audit (illustrative)
Pieces: 9 pages, each owns app/dashboard/<page>/** and its e2e spec
Check: vitest file per page + axe in the page spec
Width: 9 builders (sonnet) -> 1 gate (haiku) -> 1 review (opus)
Peak agents: 9 of the session's 10 allocation
```

### 5. Stop rules and guardrails

#### 5.1 Usage tiers

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> Caution: 5h ≥ 80% or week ≥ 85%
  Caution --> Freeze: 5h ≥ 90% or week ≥ 95%
  Caution --> Normal: window resets
  Freeze --> Normal: window resets, re-read state
  note right of Caution: halve agents, skip optional work
  note right of Freeze: no new agents, WIP commit,\nresume checklist, stop.\nNo review start ≥ 93%
```

An exception to a tier is the user's, for one unit and one window only.

#### 5.2 Before budget runs out (always)

1. Let running agents finish; start none.
2. WIP commit on the **topic branch** only, through the hooks:

   ```bash
   git add <owned files>
   git commit -m "chore: wip cl5 - stack synthesises, alarms not wired"
   ```

   The squash merge later replaces it. Never on `main`, never `--no-verify`.
3. Write the resume checklist to `temp/run-<slug>/state.md` and post it to
   the user:

   ```markdown
   ## Resume — CL5 (branch feature/cl5-collector-stack @ a1b2c3d)
   - [x] Stack skeleton + synth test
   - [ ] Alarms (spec: Platform — Alarms)
   - [ ] Branch gate (last run: typecheck ok, 2 infra tests failing)
   - [ ] Review
   Next action: fix infra/test/collector-stack.test.ts "schedule" case.
   ```

#### 5.3 Never

| Never | Why / source |
|---|---|
| Commit or push to `main`; force-push; `reset --hard` | Rule 31; settings deny list |
| `--no-verify` | Rule 50.5 |
| Deploy (`cdk deploy`, `sam deploy`), `aws … delete-*` | User action; deny list |
| Commit `temp/`, secrets, real AWS account IDs | CLAUDE.md, Rule 50.9 |
| Static AWS keys | Rule 50.1 |
| Skip, quarantine or weaken a test | Rule 70.4, 70.7 |
| Edit another unit's files | Coordinator §2a |
| Cache authorization data | Rule 60.10 |

#### 5.4 Retry limits

| Situation | Limit, then |
|---|---|
| Review loop | 3 rounds → hand open blockers to the user (Rule 70.7) |
| Model wrong twice | haiku → sonnet → opus; escalations count as retries |
| Same failing command | 5 launches → stop and ask |
| Network push | 4 tries with backoff |
| CI red | one `fix/` branch through the loop; no empty commits to re-trigger |

#### 5.5 Stop and ask the user

- Anything irreversible, any deploy, pushing `main`, production config.
- Who may do what (roles, permissions), weakening a control, legal or
  privacy wording (implementation-phases — *Decision policy*).
- Starting PERF-0 … PERF-4; numbers for PR1; the CL4 simulator capture.
- A needed file is owned by another unit; a spec conflict with no clear
  precedent; a found secret.
- Otherwise decide (Rule 00.3): pick the common practice, record it in the
  spec as an agent decision with its reason, and report it.

### 6. Status and backlog (2026-12-09)

| # | Unit | State | Waits for |
|---|---|---|---|
| 1 | Spec checkboxes (PR #120) | open | review |
| 2 | **CL5** CollectorStack, synth only | next | — |
| 3 | **CL4** collector source adapters | blocked | user's simulator capture (G1–G9, Cost Explorer lag) |
| 4 | **PR1** Sydney price entries + generator | queued | CL4; user confirms numbers |
| 5 | **CL6** registry read by `Query` | queued | CL5 (PERF-1b ✓) |
| 6 | PERF-0 … PERF-4 caching | parked | user's go |
| 7 | AWS set-up, deploy, PERF-1b backfill, live table | last | user's actions |
| — | Phase 4.9b tag coverage | deferred | a spec for its data path |

```mermaid
flowchart LR
  PR120[PR #120 docs] --> CL5
  CAP[/User: simulator capture/] --> CL4
  CL4 --> PR1
  CONF[/User: confirm prices/] --> PR1
  CL5 --> CL6
  PERF1b[PERF-1b ✓] --> CL6
  GO[/User: go/] --> PERF[PERF-0..4]
  CL6 --> DEPLOY[/User: AWS set-up + deploy/]
  PR1 --> DEPLOY
```

Parallel-safe now: CL5 and PR #120 (disjoint files). CL4 can join as soon
as the capture exists; it shares no files with CL5 except the shared
append-only list.

Open issues: #90 (gitleaks replaces custom scanners), #106 (docs update),
#107 (delete unused workflows). Accepted risk: `picomatch` ReDoS (dev-only).

### 7. References

- [Session roles](session-roles.md) — planner, coordinator, workers; limits.
- [Dynamic workflows](dynamic-workflows.md) — where fan-out fits.
- [Testing guide](testing.md) — Vitest projects, e2e table and lock.
- [Rule 70](../../.claude/rules/70-agent-workflow.md) — the TDD agent loop.
- [`coordinator_prompt.md`](../../.claude/prompts/coordinator_prompt.md) §2a,
  §3, §3a — ownership, usage tiers, agent pool.
