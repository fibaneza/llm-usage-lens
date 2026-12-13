# Run plan — e2e on its own table, stale test tables swept, seconds on audit times (units FT0, ET1, AT1)

Planner, 2026-12-02. Package: `temp/planner/e2e-table-audit-seconds/`.
Nothing here is built or tested.

## 1. The ask

Coordinator relay, 2026-12-01T20:59:03Z (the user, 2026-12-02,
"Recommended options and continue"):

1. "plan a small unit so e2e uses its own DynamoDB table (never resets the
   dev bedrock-usage table on :8000) and cleans up its
   bedrock-usage-test-* tables";
2. "the audit Time column gets its seconds back (HH:MM:SS, Sydney, Rule
   20.15) - an instant on an audit record needs seconds for ordering and
   forensics; fold it into the same small round."

## 2. What the repository shows (read on `main` at `97129a02`)

- `E2E_TABLE` in `apps/dashboard/e2e/support/constants.ts` is
  `"bedrock-usage"`, the table `pnpm dev` uses. Three seed fixtures under
  `apps/dashboard/test/fixtures/` (`e2e-identity-seed.ts`,
  `e2e-password-user-seed.ts`, `e2e-litellm-connection-seed.ts`) and
  `apps/dashboard/probe/probe-constants.ts` hold the same name as a
  literal and write and delete items there.
- The role-probe project already has its own table and seeds it itself
  (`test/fixtures/role-probe-seed.ts`).
- CI's `e2e` and `e2e-dev` jobs run `pnpm db:create-table` and
  `pnpm db:seed` before `pnpm test:e2e`.
- Which write removed the user's people on 2026-12-01 is **not known**.
  The newest records in the table were an e2e run's. Moving e2e off the
  table removes e2e as a cause; it does not prove it was the cause.
- Integration tests: one `bedrock-usage-test-<pid>-<slot>-<suffix>` table
  per file, deleted when the run ends
  (`test/setup/integration-global-setup.ts`). A killed run leaves them;
  about 400 are on the local instance now.
- `lib/sydney-time.ts` gives minutes only; the Audit log
  (`components/settings/access/AuditLogSection.tsx`) uses it.

## 3. Decisions and questions

Agent decisions (reasons in `spec-changes.md`):

- **ET-D1** `E2E_TABLE = bedrock-usage-e2e`, one constant, also for the
  LiteLLM probe. **ET-D2** `pnpm test:e2e` prepares the table itself,
  inside the lock, before a server starts. **ET-D3** a fresh table every
  run. **ET-D4** the prepare step refuses a non-local endpoint and the
  default table name. **ET-D5** CI's e2e jobs drop their create and seed
  steps.
- **ET-D6** at the start of an integration run, test tables older than 3
  hours are deleted. **ET-D7** `pnpm db:clean-test-tables` (`--all` for
  every test table). **ET-D8** only names starting with
  `bedrock-usage-test-` are ever candidates.
- **AT-D1** audit records show `1 Dec 2026, 14:05:09 AEDT`; **AT-D2**
  every other instant keeps minutes; **AT-D3** the P5T rules hold;
  **AT-D4** API and CSV unchanged.

**Question for the user** (answered 2026-12-02: Q-ET-1 "Yes, three files once"; ET1 runs the three named specs locally, once, inside the lock, before `ready`):

- **Q-ET-1 — may ET1 run a few e2e specs locally, once?** ET1 changes the
  e2e harness itself, and the standing rule is no local e2e (user,
  2026-11-30). Default: **no** — ET1 is proved by its integration tests,
  `--list`, and CI on the push, and it lands alone so a red CI run is
  its own. The planner's recommendation is **yes**: one run inside the
  lock of `e2e/dev-login.spec.ts`, `e2e/manage-user-page.spec.ts` (they
  use the seed fixtures) and `e2e/teams.spec.ts` (seeded data), because
  a harness mistake would otherwise show only after the push and turn
  `main` red for every unit.

## 4. Units

| Unit | What | Session | After |
|---|---|---|---|
| FT0 | Spec text (`spec-changes.md` A1–A4), branch `docs/e2e-table-audit-seconds` | the coordinator | — |
| ET1 | e2e on its own table; the sweep; the clean-up command; CI steps | `bedrock_worker` | FT0 |
| AT1 | Seconds on audit times | `bedrock_worker` | ET1 |

`bedrock_worker` is idle until the CL4 capture and holds PERF-1b
(coordinator, 2026-12-01). Recommended order: **ET1 → AT1 → PERF-1b**:
ET1 stops e2e writing to the dev table, which the user meets now, and
PERF-1b then merges a `main` that already has it. The coordinator may
choose otherwise; the three units share no file.

## 5. Deliverables

- **ET1.** The constant and its users; the prepare step and its place in
  `pnpm test:e2e` and the probe commands; the sweep in the integration
  global setup; `pnpm db:clean-test-tables`; the two CI jobs; the testing
  guide and `.github/ACTIONS.md`. T-ET1–T-ET7.
- **AT1.** The seconds function and its use in every list of audit
  records. T-AT1–T-AT4.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| ET1 | `apps/dashboard/e2e/support/constants.ts`; `apps/dashboard/test/fixtures/e2e-identity-seed.ts`, `e2e-password-user-seed.ts`, `e2e-litellm-connection-seed.ts`; `apps/dashboard/probe/probe-constants.ts` and `probe/playwright.probe.config.ts`; `apps/dashboard/playwright.config.ts`; `apps/dashboard/package.json` and the root `package.json` (the script lines only); `scripts/e2e-lock.mjs` (comment, and the prepare call if it goes there); the new prepare script `scripts/e2e-prepare-table.ts` and the clean-up script under `scripts/`; `.claude/prompts/worker_prompt.md` (~:236) and `.claude/prompts/coordinator_prompt.md` (~:311-317), task: replace the reset-and-seed step (`pnpm db:seed:empty && pnpm db:seed`) with `pnpm test:e2e <specs>` (ET-D2; *the `--` form was dropped 2026-12-09, unit FU1*); `apps/dashboard/test/setup/integration-global-setup.ts` and its test; `.github/workflows/llm-usage-lens-build.yml` (the e2e jobs' two steps); `.github/ACTIONS.md`; `docs/guides/testing.md` |
| AT1 | `apps/dashboard/lib/sydney-time.ts` and its test (additions only); `apps/dashboard/components/settings/access/AuditLogSection.tsx` and its test; `apps/dashboard/e2e/manage-audit.spec.ts` |

- ET1's files are on the shared-files list of the E2E budget (Rule
  70.12): every unit that is active when ET1 lands merges `main` before
  its own gate. No other queued unit edits them: P5A, P5R and P5J (Round
  6) add or edit spec files, not the harness.
- `scripts/lib/run-seed.ts` and `scripts/create-table.ts` are **called**,
  not edited; if an export is missing, ET1 adds only the export.
  PERF-1b owns their contents.
- AT1 adds one function to a module nine files import; it changes no
  existing export.

## 7. Tests

| Tests | Layer |
|---|---|
| T-ET1 | Structure (reads files; run it by name, `--changed` misses it) |
| T-ET2–T-ET5 | Integration, DynamoDB Local, with their own table names and an injected clock |
| T-ET6 | `playwright test --list`, both server modes |
| T-ET7 | CI, after the user's push |
| T-AT1, T-AT2 | Unit. T-AT3: component. T-AT4: E2E, written and listed |

## 8. Orchestration

- Workflow: `workflow-bedrock_worker.md`; the user's opt-in in the
  session.
- Agents: ET1 at most 4 started, 2 at once; AT1 at most 2 started, 1 at
  once; sonnet.
- E2E: Q-ET-1 answered yes (user, 2026-12-02); the three named
  specs, once, inside the lock, before `ready`.
- Review: ET1 quality with security scope for the delete paths (what may
  be deleted, the endpoint guard) — no UI reviewer; AT1 quality and the
  UI reviewer.
- ET1 changes test infrastructure, so its gate is the **full** Vitest at
  the final commit (Rule 70.12).
- Landing: ET1 alone; the user pushes; CI's `e2e` and `e2e-dev` must be
  green before the next unit lands on top (T-ET7).
- Usage: about 3 points of the week by the Round 6 assumption (not
  measured).

## 9. Guards and out of scope

- Nothing deletes or resets `bedrock-usage`, and nothing touches a
  non-local endpoint. `pnpm dev` and the `db:*` commands keep the default
  table.
- Only `bedrock-usage-test-…` tables are swept; never a table of a run
  younger than 3 hours, unless the user runs the command with `--all`.
- No spec's assertions are changed by ET1; a spec that fails on a fresh
  table is reported, not weakened.
- AT1 changes no other instant's text, no API answer and no export.
- Not built: a table per worktree for parallel e2e runs (the lock stays);
  a clean-up of the old `.next-*` directories; finding what emptied the
  dev table on 2026-12-01.
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Answer Q-ET-1, or let the default (no local e2e) stand.
3. In the `bedrock_worker` session: the workflow opt-in and the `/goal`
   line (§11).
4. Push `main` after ET1 lands and wait for CI before the next landing.
5. Once, after ET1: reseed the dev table if it is still empty of your own
   data (`pnpm db:seed` overlays the seed; your own people must be
   created again — e2e will no longer remove them).

## 11. Goal lines

`/goal <UNIT> of docs/plans/20261202_e2e_own_table_audit_seconds.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` ET1 or AT1 (`bedrock_worker`).
