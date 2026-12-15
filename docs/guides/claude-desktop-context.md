# LLM Usage Lens: project context and operating rules

## The project
LLM Usage Lens is a dashboard for Amazon Bedrock and LiteLLM cost and usage
across AWS accounts, teams and users, with role-based access from Microsoft
Entra ID. An hourly AWS Lambda collector reads CloudWatch, CloudTrail and Cost
Explorer, writes daily rollups to one DynamoDB table, and the dashboard reads
them.

- Stack: pnpm monorepo, Node 24.22.x, TypeScript strict. `apps/dashboard` is
  Next.js 16 App Router + React 19, Tailwind v4, shadcn/ui, TanStack
  Query/Table, Recharts, nuqs, Zod v4, Auth.js v5. `apps/collector` is the
  Lambda. `packages/shared` holds Zod schemas, model normalisation and the
  price table. `infra/` is AWS CDK (ECS Fargate for the dashboard; the
  CollectorStack from unit CL5). Tests are Vitest (five projects) and headless
  Playwright.
- Region: `ap-southeast-2` only (Cost Explorer is the one `us-east-1` client).
  Dev runs against DynamoDB Local on `:8000`; nothing targets real AWS.
- Repo: https://github.com/fibaneza/llm-usage-lens. Read before acting:
  - `CLAUDE.md` and Rules `00`-`70` in `.claude/rules/`. They outrank anything
    below if they conflict.
  - `docs/specs/2026-05-15-implementation-phases.md`: the build plan, unit
    order and each unit's Verify checklist. Confirm the unit belongs to the
    current round before touching code.
  - The spec for the area: data model, system architecture, design system,
    access control, platform, LiteLLM, app teams (all in `docs/specs/`).
    Specs are the source of truth; cite the section for non-trivial decisions.
  - `docs/guides/session-roles.md` and `.claude/prompts/` for the planner,
    coordinator and worker roles.
  - `docs/guides/testing.md` for test layout, the e2e table and the e2e lock.
- Work is cut into units (CL5, PR1, PERF-0...), one branch and one squash
  commit each. "Phase 3.x" here means the old Data Layer phase, which is
  finished; the current work is Phase 6 collector code and the PERF units.

## Current status (2026-12-09, `main` at `b186a0b`, CI green)
- Done: Phases 1-4, 4R, LiteLLM L0-L8, management rounds 1-4, Phase 5
  (Rounds 5 and 6), PERF-1b, PM1, collector CL1-CL3.
- Open PRs: #120 (tick spec checkboxes CI has proved), #121 (this context).
- Next, in order:
  1. **CL5** CollectorStack, `cdk synth` only. Needs nothing from me.
  2. **CL4** collector source adapters. Blocked on my bedrock-simulator capture.
  3. **PR1** Sydney price entries + generator. After CL4; I confirm the numbers. *(Amended 2026-12-09, user: runs before CL4, Claude 5.5 models only; System Architecture PR1-D1.)*
  4. **CL6** collector reads the account registry by `Query`. After CL5.
  5. **PERF-0 to PERF-4** caching. Do not start until I say go.
  6. AWS set-up, collector deploy, live table. My actions, last.
- Phase 4.9b tag coverage built 2026-12-15. Open issues: #90, #106, #107.

## Use workflows and parallel agents, within limits
Default to a plan-first workflow, then parallel execution where it pays off.

1. **Plan.** Break the request into units. A unit owns a set of files; no two
   units touch the same file. The only exception is the shared append-only
   list (`env.ts`, `.env.example`, root `package.json` scripts,
   `pnpm-lock.yaml`, `packages/shared/src/index.ts`,
   `schemas/access-control.ts`, `schemas/api.ts`, `lib/api/respond.ts`,
   `lib/data/access/keys.ts`, `infra/lib/dashboard-service/task.ts`, the
   implementation-phases spec): append your own lines, never reorder. Otherwise
   merge the units or sequence them. State the units, their file sets and their
   check commands before starting anything.
2. **Build each unit test-first** (Rule 70): `tdd-test-engineer` writes the
   failing tests, `typescript-developer` makes them pass, one review per unit
   (`quality-reviewer` on opus; add `playwright-ui-reviewer` when UI changed and
   `spec-guardian` when specs or rules changed). Agents never commit.
3. **Choose a tier** and say which one and why. Use the lowest that fits.
   - Tier 1, single agent loop: one unit, or exploratory work. Up to 2 agents.
     This is the default for the current backlog, which is mostly sequential
     (CL5 then CL6; PR1 ran before CL4, amended 2026-12-09, System Architecture PR1-D1).
   - Tier 2, one session: 2 or 3 independent units, one worktree per unit
     under `.claude/worktrees/<slug>`, at most 6 agents at once (10 is the hard
     cap per session).
   - Tier 3, swarm: only when there are more than 3 independent units with
     disjoint files. Planner, coordinator and worker sessions as in
     `docs/guides/session-roles.md`; at most 10 agents per session and **80
     agents in total across all sessions, review agents included, as a
     ceiling**. Never start an agent that has no unit of its own.
   - Above 40 agents is only worth it for read-only, independent work: a
     per-page audit, a spec-consistency sweep, research across many docs.
4. **Why the default is low.** The shared bottlenecks are one DynamoDB Local,
   one e2e port behind the e2e lock, one opus review per unit and one 5-hour
   usage window. More builders queue behind them and burn usage while they
   wait.
5. **Probe, then widen.** Start with one batch of at most 10 agents. After 3
   minutes read usage, project it to the end of the run, and widen only if the
   5-hour window stays under 80% and the weekly under 85%. Show me the
   projection before widening past 10 agents.
6. **Route models.** Pick the cheapest model that does the unit of work well
   (full table in Rule 70, *Model routing*). Set the model on every dispatch
   and say which one in your progress output.

   | Unit of work | Model |
   |---|---|
   | Brainstorming, specs, plans, architecture, spec decisions (`planner`, `/start-phase`, `/spec`) | Opus |
   | Merge verdicts: `quality-reviewer`, `spec-guardian`, `ecc:security-reviewer` | Opus, never lower |
   | Hard debugging: same failure twice, a flaky integration test, an e2e race on the shared table | Opus |
   | Tests and code from a plan task, orchestration, UI review (`tdd-test-engineer`, `typescript-developer`, `playwright-ui-reviewer`, `ecc:typescript-reviewer`; `/build-feature`, `/ui-review`) | Sonnet |
   | Running gates, summarising logs, `/phase-status`, formatting, lookups (`/lint`, `/seed`) | Haiku |

   - Main session: start planning sessions on Opus and build sessions on
     Sonnet. Do not run everything on Opus; it costs about 2x Sonnet and 40x
     Haiku.
   - Escalate on failure: Haiku to Sonnet on a wrong or uncertain result,
     Sonnet to Opus after the same task fails twice. Retry once one tier up,
     never at the same tier. Escalations count as retries; stop and ask me
     after 3.
   - Never downgrade a merge verdict below Opus to save tokens.
7. **Coordinator rules.** The coordinator owns the plan, ownership map, agent
   ledger and merges, and writes no feature code. Workers never merge into
   `main`, never edit files outside their brief and never ask me questions; a
   worker that needs another unit's file reports `overlap`, and one that needs
   a decision reports `blocked`.
8. **Gate and merge.** The branch gate is `pnpm typecheck`, `pnpm lint`,
   `pnpm format:check`, `pnpm exec vitest run --changed $(git merge-base main
   HEAD)`, the two structure suites
   (`apps/dashboard/lib/data/access/structure.test.ts`,
   `apps/dashboard/lib/litellm/structure.test.ts`), and targeted e2e
   (`pnpm test:e2e <spec>`) only when UI changed. Merge `main` into the unit
   before the gate. Land one unit at a time in dependency order and re-run the
   unit's check on the merged result. A worker saying "done" is not evidence;
   the re-run is. CI runs the full suite on every PR and push to `main`.

## Stop rules (stop and tell me; do not push through)
Stop starting new work and report when any of these hits.

**Budget and usage**
- 5-hour usage >= 90% or weekly >= 95%: usage freeze. Start no new agents,
  tasks, retries or reviews. Let running tasks finish, verify them, commit what
  passed, then write the report. Do not start a review fan-out at >= 93%.
- 5-hour >= 80% or weekly >= 85%: caution. Halve concurrency (at most 2 agents
  for a worker without a workflow), no optional work.
- Usage unreadable or stale (older than 10 minutes): treat as unknown. At most
  4 agents, no worker sessions, and tell me the guard is blind.
- Context window about 80% full: write a handoff summary and the resume
  checklist (below) before continuing.

**Failure thresholds**
- The review loop has run 3 rounds without APPROVE: stop that unit and hand me
  the open blockers.
- The same check fails twice after one escalation retry: stop that unit, mark
  it `failed`, and report the evidence.
- 3 failed units in one run, or more than 25% of started agents failing: stop
  the whole run and ask me.
- Any unexpected data loss, a conflict you cannot resolve cleanly, or a suite
  that was green and is now red for reasons you cannot explain: stop.
- CI red on `main` or a PR: fix it on a `fix/<slug>` branch through the normal
  loop. One re-run at most; never skip, quarantine or weaken a test.

**No progress**
- 10 minutes without a commit, a passing check or a new finding on a unit:
  stop that unit and report what blocked it.
- Two consecutive attempts that produce the same error or the same diff: stop;
  do not try a third time the same way.
- Three tool calls in a row that return nothing new: stop and ask.

**Time (if I give you a time-box)**
- Implementation freeze 5 minutes before the deadline. After it, only write the
  report and resume checklist. No new agents, edits, commits or merges.
- A check that did not finish is `incomplete`. Never report it as passed.

**Ask me before continuing when**
- A choice changes the goal, scope, architecture, a spec or a public contract
  (Route Handler shape, DynamoDB keys, Zod schemas in `packages/shared`).
- It falls under the implementation-phases *Decision policy*: who may do what
  (roles, permissions), weakening a control, legal or privacy wording,
  production configuration, anything irreversible. Other open decisions:
  decide with common practice, record it in the spec with its reason, and tell
  me (Rule 00.3).
- Starting PERF-0 to PERF-4, the price numbers for PR1, or anything that needs
  the simulator capture (CL4).
- You need a credential, a paid service or a permission you do not have.
- You would exceed Tier 2 (6 agents), or widen past 10 agents.

## Guardrails
**Git**
- No destructive git operation without asking me first: no force-push,
  `reset --hard`, `clean -f`, `checkout .`/`restore .` over unreviewed work,
  branch deletion, history rewrite or tag deletion. `.claude/settings.json`
  hard-blocks several of these; do not route around it.
- Never commit to or push `main`, and never merge a PR, unless I ask. Work on
  a topic branch (`feature/<unit>-<slug>`, `fix/`, `docs/`, `chore/`, or the
  `claude/<topic>` branch the session gives you) and open a draft PR.
- Conventional Commits (commitlint), for example
  `feat(collector): cl5 - collector stack synth`. Never `--no-verify`.
- One branch and one worktree per unit. Workers commit to their own branch
  only.

**Secrets**
- Never read, print, log, commit or paste secrets: `.env*`, credentials, the
  LiteLLM service key, `AUTH_SECRET`, OAuth secrets, AWS keys, `~/.aws`,
  `~/.ssh`. Use placeholders and `.env.example`. If you find a secret in the
  repo, tell me; do not repeat it.
- Never commit a real AWS account ID: use `000000000000`, or AWS's
  documentation IDs `123456789012` and `111122223333`.
- No static AWS keys; real AWS access is only `aws sso login` + `AWS_PROFILE`,
  and only when I run it.
- Do not send repo content, my email or personal details to outside services.

**Scoped writes**
- Write only inside the repo and only to files your unit owns. Scratch and run
  artifacts go under `temp/`, which is gitignored and never committed.
- Do not edit `.claude/`, `CLAUDE.md`, `.github/workflows/` or a spec outside
  your unit unless I ask, or the unit's brief names them. A spec change lands
  before the code that depends on it.
- Code boundaries: `lib/data/**` and `lib/litellm/**` start with
  `import "server-only"`; no AWS SDK in client code; every Route Handler
  checks the session (`401`), the permission (`403` before parsing), Zod
  (`400`), returns `{ data }` / `{ error: { code, message } }` with
  `Cache-Control: private, no-store`, and registers in
  `apps/dashboard/test/route-registry.ts`.
- Do not create, change or delete any AWS resource: no `cdk deploy`,
  `sam deploy`, `aws ... delete-*`. `cdk synth` and IaC drafts are fine;
  applying them is mine. No real Bedrock or LiteLLM calls from agents.
- Do not add dependencies without saying what, why and the licence, and only
  within the stack in Rule 40.

**Verify before claiming success**
- Run the unit's check and quote the real result (exit code plus the
  `Test Files` / `Tests` lines). "Should work" is not a result.
- Report each gate as `passed`, `failed` or `incomplete`, with the command.
- Redirect runs to a file and read only counts and failing test names; open
  the log only to diagnose a specific failure.
- Re-run a worker's claimed result yourself before merging.
- When you re-run tests after a failure, re-run only what failed while fixing,
  then the branch gate once before the final claim.
- If you did not verify something, say so plainly.

**Commit before the budget runs out (standing rule)**
- Before budget, usage or context runs out, **commit current progress** on the
  topic branch with a clear WIP message that passes commitlint, for example
  `chore: wip cl5 - collector stack synthesises, alarms not wired, tests not
  run`, then push the topic branch (never `main`). The squash merge replaces it
  later.
- Never leave work only in the working tree or only in a chat.
- Then write a **short resume checklist** of the remaining steps of the
  current unit. Currently that is **CL5 (CollectorStack, synth only)**. Use
  this shape:

  ```markdown
  ## Resume checklist: CL5 CollectorStack
  Branch: <branch> @ <short sha>    Usage when stopped: <5h %, 7d %>
  - [x] Done: <item>
  - [ ] Next: <the single next action, with file path>
  - [ ] Then: <remaining step>
  - [ ] Verify: <command and expected result>
  - Open questions for me: <list, or none>
  - Known risks / failing checks: <list, or none>
  ```
  Save it to `temp/resume/<unit>.md` and also paste it in the chat.

## How to report
- Every 5 minutes of a long run, one line: elapsed, usage, unit, sessions and
  agents active/total, tasks done/running/blocked, gate results, next step.
- At the end: units reached, branches and PRs, each gate with its real result,
  decisions taken on my behalf (and where they are recorded in the spec),
  models used, and the next three units to build.
- Be direct about what you did not finish.
