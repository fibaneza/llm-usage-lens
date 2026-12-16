# Testing guide

How the Vitest suite of the dashboard workspace is laid out and run. Rule 60
(*Testing*) holds the conventions; this guide is the map. Written 2026-11-17
by the test-structure chore ([plan](../app-refactor.md)).

Out of scope here: the Playwright e2e suite (`apps/dashboard/e2e/`, headless
only — Rule 70.11) and the standalone simulator (`tools/bedrock-simulator/`,
own test setup).

## Projects

One root [`vitest.config.ts`](../../vitest.config.ts) with five projects (the fifth, `collector`, added 2026-12-01 by unit CL1; System Architecture — *Collector code layout*).

| Project | Environment | Matches | Needs |
|---|---|---|---|
| `unit` | jsdom (React Testing Library, jest-dom, user-event) | `apps/**` (not `apps/collector/**`), `packages/**`, `scripts/**` — `*.test.ts(x)` | nothing |
| `integration` | node | `*.integration.test.{ts,tsx}` under `apps/`, `packages/`, `scripts/` | DynamoDB Local on `:8000` |
| `integration-serial` | node | the `*.integration.test.ts` files that cannot run beside others (below; today one) | DynamoDB Local on `:8000` |
| `infra` | node | `infra/**/*.test.ts` (CDK stack tests) | nothing |
| `collector` | node | `apps/collector/**/*.test.ts` except `*.integration.test.ts` (the collector's unit tests; its DynamoDB Local tests run in `integration`) | nothing |

- `collector`: `apps/collector/tsconfig.json` maps `@/*` to the dashboard **for tests only** (the T-CL20 integration test reads rollups with the dashboard's read functions); `apps/collector/src/structure.test.ts` fails if a non-test file under `src/` or `scripts/` imports `@/` or the dashboard (Rule 10.5).
- `unit` loads [`test/setup/vitest.setup.ts`](../../apps/dashboard/test/setup/vitest.setup.ts)
  (jest-dom matchers and the jsdom shims).
- `integration-serial` has the same settings as `integration` (one shared
  object in `vitest.config.ts`) but lists only the files in
  `SERIAL_INTEGRATION_FILES`, runs them one after the other (`fileParallelism:
  false`, `maxWorkers: 1`) and after the `integration` group
  (`sequence.groupOrder: 2`). Its files are excluded from `integration`. Its global
  setup teardown runs once per project at the end of the whole run and only
  deletes this run's tables, so the repeat is harmless. Files (implementation-phases — *Maintenance — test clean-up, second pass, and test speed*, D-TS5):
  - `scripts/lib/run-seed.integration.test.ts`: a heavy writer that reaches the
    60 s timeout beside parallel files.
  A unit whose new integration test fails only in parallel reports it and adds
  the file to `SERIAL_INTEGRATION_FILES` as a shared line (implementation-phases — *Maintenance — test clean-up, second pass, and test speed*, D-TS5).
- `integration` runs as its own group after `unit` and `infra` (`sequence.groupOrder: 1`;
  Vitest needs a separate group for a per-project worker cap), files in
  parallel, at most 4 workers (this project only).
  [`test/setup/integration-file-table.ts`](../../apps/dashboard/test/setup/integration-file-table.ts)
  gives each test file its own table, `bedrock-usage-test-<pid>-<slot>-<suffix>`
  (slot = `VITEST_POOL_ID`, suffix = random), and creates it before the file's
  tests. It is per file, not per worker, because Vitest frees a pool slot when a
  file ends without waiting for the old worker, so the next file can get the
  same slot while the old worker still writes. At the end of the run
  [`test/setup/integration-global-setup.ts`](../../apps/dashboard/test/setup/integration-global-setup.ts)
  deletes every table of this pid (and refuses a non-local endpoint), so
  several worktrees can share one DynamoDB Local. A run that is killed
  (SIGKILL, a closed terminal) skips that teardown and leaves its tables
  *(superseded 2026-12-02 by ET-D6–ET-D8 below: the next run sweeps them; the
  old advice to delete them by hand no longer applies)*.
  - **Stale test tables (unit ET1).** The sweep, `db:clean-test-tables` and the
    e2e prepare step delete tables only through the SDK's `DeleteTable` on the
    DynamoDB Local client (`isLocalEndpoint`); they never call the `aws` CLI,
    which the settings deny list blocks and which must not be routed around.
    - **ET-D6 — the sweep.** At the **start** of an integration run the
      global setup deletes every `bedrock-usage-test-…` table that was
      created more than **3 hours** ago (`CreationDateTime`), and at the end
      it deletes this run's tables as before. *(Agent decision; reason: a
      table's age is true on any machine and in any process namespace,
      where a "is this pid alive" test is not when a container and the host
      share one DynamoDB Local; no run lasts 3 hours.)* It never deletes a
      table of another run that is younger than that, so several worktrees
      can still share one instance. The sweep and the script work against
      whatever `DYNAMODB_ENDPOINT` the run uses (`:8010` included, not only
      `:8000`), after the `isLocalEndpoint` check.
    - **ET-D7 — by hand.** `pnpm db:clean-test-tables` does the same sweep on
      demand; `--all` deletes every `bedrock-usage-test-…` table whatever its
      age, for when no run is active.
    - **ET-D8 — what is never deleted.** Only names that start with
      `bedrock-usage-test-` (with the dash) are candidates: never
      `bedrock-usage`, `bedrock-usage-e2e`, `bedrock-usage-probe-r5` or any
      other table. A non-local endpoint is refused before any call.
- Every project sets `restoreMocks`, `unstubEnvs` and `unstubGlobals`: spies,
  `vi.stubEnv` and `vi.stubGlobal` are undone after each test. A test does not
  need its own `afterEach` for them.
- `.spec.ts` is Playwright's suffix; Vitest never picks it up.

## Where a test goes

| Kind | Location and name |
|---|---|
| Unit test of `foo.ts` / `Foo.tsx` | next to it: `foo.test.ts`, `Foo.test.tsx` |
| Integration test of `foo.ts` (DynamoDB Local) | next to it: `foo.integration.test.ts` |
| A Route Handler's own test | `route.integration.test.ts` in the route's folder |
| A test that covers several routes or modules | `__tests__/` at their lowest common directory — `app/api/__tests__/` (cross-route contracts, scoping, write-route enforcement), `app/dashboard/__tests__/` (pages across routes), `app/api/litellm/connection/__tests__/`, `app/api/litellm/team-links/__tests__/` |
| A named aspect of one source | `<source>.<aspect>.test.ts` — `AppSidebar.mobile.test.tsx`, `master-user.persistence.test.ts`. Never a run or a review round (`*.r1`, `*.review`): extend the canonical file instead (Rule 60.24a) |
| CDK stack tests | `infra/test/` — the one exception: they assert on synthesised stacks and have no one-to-one source file |
| E2E | `apps/dashboard/e2e/*.spec.ts` (Playwright) |

Shared test code lives only in `apps/dashboard/test/`, never under `lib/` or
`components/`, imported as `@/test/<folder>/<file>`:

| Folder | Holds |
|---|---|
| `test/setup/` | Vitest setup: `vitest.setup.ts` (+ its own test), `integration-global-setup.ts`, `server-only-stub.ts` |
| `test/fakes/` | Stand-ins for dependencies: `next-cache-fake`, `otel-fake`, `fake-litellm`, `fake-litellm-gateway`, `fake-litellm-views`, `api-stubs`, `access-ui-stubs` |
| `test/fixtures/` | Data builders and seeds: `rollup-builder`, `scope-fixtures`, `access-viewers`, `route-sessions`, `e2e-identity-seed`, `role-probe-seed` |
| `test/support/` | Helpers: `test-support`, `render-providers`, `chart-test-utils`, `csv-test-support`, `matrix-route-support`, `governance-route-support`, `password-test-support`, `access-test-support`, `keys-test-support`, `litellm-member-writes-support`, `litellm-team-writes-support` |
| `test/route-registry.ts` | The registry the shared route-contract suite iterates; a new Route Handler registers here (Rule 60.23) |

`apps/dashboard/e2e/support/` is Playwright's own support folder and stays
separate.

## Running

DynamoDB Local first, for anything that runs `integration`:

```bash
docker compose -f .devcontainer/docker-compose.yml up -d dynamodb-local
```

| Command | Runs |
|---|---|
| `pnpm test` | all five projects |
| `pnpm test:unit` | `unit` only (no DynamoDB) |
| `pnpm test:integration` | `integration` and `integration-serial` |
| `pnpm test:infra` | `infra` only |
| `pnpm exec vitest run --project collector` | `collector` only (no DynamoDB) |
| `pnpm exec vitest run --project integration --no-file-parallelism` | integration files one at a time, for a debug (or `--maxWorkers=1`) |
| `pnpm exec vitest run path/to/foo.test.ts` | one file |
| `pnpm exec vitest run --project unit lib/auth` | one project, filtered by path |
| `pnpm exec vitest run --changed $(git merge-base main HEAD)` | the tests impacted by a branch (Rule 70.12) |
| `pnpm test:coverage` | all five projects with coverage |
| `pnpm check` | the full local gate (typecheck, lint, format, all tests, build, bundle scan) |

The pre-push hook runs `unit` and `infra`; CI runs everything
([git hooks](git-hooks.md), [`.github/ACTIONS.md`](../../.github/ACTIONS.md)).
Read results, not logs: redirect a run to a file and read the exit code and
the `Test Files` / `Tests` lines (Rule 70.12).

### Prefixed e2e project (unit BP)

Unit BP (Platform spec — _Base path_) adds **one small Playwright project**
for the app served under `/llm-lens`. It has its own production server on
port **3214** (3211 to 3213 are the main server, the fake LiteLLM server and
the role-probe server), its own `NEXT_DIST_DIR`, and is built with
`NEXT_PUBLIC_BASE_PATH=/llm-lens`. Specs are `e2e/base-path*.spec.ts`; the
main project ignores them and the prefixed project runs only them. Specs use
explicit prefixed URLs (a `baseURL` with a path does not prefix
`goto("/dashboard")`). The session forge adds its cookie with `domain` and
`path`, not `url` (`addCookies({ url })` drops the last path segment), and
takes the cookie name and path from the same module as the auth config
(Access Control — BP-D12). Readiness is `/llm-lens/api/health`; `AUTH_URL` is
origin-only. It starts only when requested (`E2E_BASE_PATH_PROJECT=1` or `--project=base-path`), because Playwright starts every `webServer`; CI does not run it yet (Platform — BP-D15). It runs once, at the green gate (Rule 70.12 — _E2E budget_):
`pnpm --filter @llm-usage-lens/dashboard exec node ../../scripts/e2e-lock.mjs playwright test --project=base-path`.

### E2E dev-server warm-up

Every `next dev` e2e run, local or CI e2e-dev, warms the cold routes before
the first test: Playwright `globalSetup` (`e2e/support/warm-up.ts`, gate
`devServerWarmUp`) compiles `/sign-in`, `/dashboard` and every role-probe
page (`e2e/support/probe-pages.ts`: add any page a role-probe spec visits),
after seeding the probe, as `r5-admin`. It then repeats the in-page (RSC)
navigations the specs do (Settings, Access tab and sub-tabs, each sidebar
link), because a page load does not compile them. It asserts no behaviour, but
fails on a status of 500 or more or a Next error overlay. The e2e dev servers
run with `E2E_DEV_NO_FS_CACHE=1` (`next.config.ts` turns off
`experimental.turbopackFileSystemCacheForDev`): a reused Turbopack dev cache
panicked with "task ... is missing in memory or persistent storage"
(2026-11-24; docs/future-improvements.md — re-enable when Next fixes it). Production servers never warm
up. Reversal, 2026-11-24: it was CI e2e-dev only; cold on-demand compilation
made `role-landing.spec.ts:232` and `settings-tabs.spec.ts:129` fail locally:
with a cold cache both failed in two runs out of two, and after the warm-up
the probe project passed 81 of 81 twice; the first navigation to an
uncompiled route took about 3.3 s with seven workers compiling. Axe scans first call `waitForAnimations`
(`e2e/support/animations.ts`), because a scan mid-transition reads
interpolated colours.

**Run local e2e outside a sandbox** (found 2026-12-14). A Claude Code
session whose Bash runs in a sandbox cannot start the e2e run: the warm-up
times out before any test, because the sandbox limits localhost and the
processes Chromium and the `next dev` servers need. The same command outside
the sandbox passed on the same Mac (3 of 3, 34 s) and in a Linux container.
It is not a repo defect; run `pnpm test:e2e` with the sandbox off.

### E2E table (unit ET1)

Replaces the sentences that said e2e uses the seeded `bedrock-usage` table
and that CI seeds it with `pnpm db:create-table` and `pnpm db:seed`.

- **ET-D1 — its own table.** `E2E_TABLE` is `bedrock-usage-e2e`. The
  main project, the prefixed project and the LiteLLM probe use it; the
  role probe keeps `bedrock-usage-probe-r5`. Every e2e fixture and seed
  takes the name from `e2e/support/constants.ts`; no other file holds a
  table name. No e2e or probe code names the default table
  (`bedrock-usage`).
- **ET-D2 — the run prepares it** *(agent decision; reason: the same
  command then works locally and in CI, and nobody seeds by hand)*.
  `pnpm test:e2e` (and the two `probe:litellm` commands) first runs one
  prepare step (`scripts/e2e-prepare-table.ts`), inside the e2e lock and before any e2e web server starts:
  it deletes `bedrock-usage-e2e` if it exists, creates it and loads the
  default seed (the profile of `pnpm db:seed`). *Built:* `scripts/e2e-lock.mjs`
  takes `--prepare` as its first argument (the `test:e2e` and
  `probe:litellm` scripts pass it); after taking the lock (at once with
  `E2E_LOCK=off`, as CI) it runs `tsx scripts/e2e-prepare-table.ts` to
  completion, then starts the command. A failed prepare releases the lock,
  exits non-zero and the command never starts. The step targets
  `DYNAMODB_ENDPOINT` (default `:8000`) and always `E2E_TABLE`, never
  `DYNAMODB_TABLE_NAME`.
- **Pass spec files without `--`** (found 2026-12-03, unit ET1): `pnpm test:e2e e2e/a.spec.ts e2e/b.spec.ts`. With pnpm 11 a `--` reaches Playwright, which then ignores the file filter and runs **every** spec. Rule 70.12 now shows the form without `--`; implementation-phases (Round 6, ET1 task line) keeps the old wording as history.
- **ET-D3 — a fresh table every run** *(agent decision; reason: a local
  run then starts as CI does, so "passes alone, fails in the full run"
  from an earlier run's leftovers cannot happen; the cost is a few
  seconds)*. State an earlier run saved (a LiteLLM connection, toggles,
  identities) is gone at the next run.
- **ET-D4 — guards.** The prepare step deletes and recreates **only** the
  exact table named by `E2E_TABLE` (`bedrock-usage-e2e`) and refuses every
  other name, the default table `bedrock-usage` included. It also refuses
  an endpoint that is not local (`isLocalEndpoint`), and then deletes
  nothing. `pnpm dev` and the `db:*` commands are unchanged and keep the
  default table.
- **ET-D5 — CI.** The `e2e` and `e2e-dev` jobs no longer run
  `pnpm db:create-table` and `pnpm db:seed`; `pnpm test:e2e` prepares the
  table. The `test` job is unchanged. `.github/ACTIONS.md` says so.

- **ET-D9 — the server pins and the runner agree, and a copied `.env*` file cannot override a pin** *(unit FU1, 2026-12-09, agent decision; reason: `pnpm test:e2e` gave false failures in `manage-user-page.spec` in a worktree that held copied `.env*` files and a shell with `DYNAMODB_ENDPOINT` set to another port)*. **What was checked:** the first hypothesis, that Next's loader overwrites a pinned process variable whose value is the empty string with the file value, is **false** for `@next/env` 16.4.6 (`loadEnvConfig`/`processEnv`): a file value is applied only for a name whose value in the initial environment is `undefined`, and `replaceProcessEnv` puts the `""` entries back, so the `""` pins (Entra, `AWS_PROFILE`, the OTLP endpoint, `NEXT_PUBLIC_BASE_PATH`) stand. Nothing in the runner loads a `.env*` file (no `dotenv`, no `loadEnvConfig` in `e2e/`, `scripts/` or the config). **What was found:** the web servers pin `DYNAMODB_ENDPOINT` to the literal `http://localhost:8000` (`playwright.config.ts`), while the prepare step (`e2ePrepareTarget`) and the seed fixtures in `test/fixtures/e2e-*-seed.ts` read `process.env.DYNAMODB_ENDPOINT ?? :8000` from the **shell**. A shell that exports another endpoint (a worker's DynamoDB Local on `:8010`, or one sourced from the copied `.env.local`) makes the runner write one database while the server reads another, which is the symptom. **The fix:** one pure function, `e2eDynamoEndpoint(env)` in `e2e/support/constants.ts`, returns `env.DYNAMODB_ENDPOINT` when it is non-empty and `http://localhost:8000` otherwise (a non-local value is still refused by the prepare step and the fixtures, ET-D4) *(superseded 2026-12-13, agent decision, unit FU1, QW2: a non-local endpoint is refused by `e2eDynamoEndpoint` itself, which throws; reason: a direct `playwright test` must never reach a non-local table)*; the `webServer` pin, `e2ePrepareTarget` and the three seed fixtures all call it, so the runner, the prepare step and the servers use one endpoint; the table stays `E2E_TABLE`, never read from the environment (ET-D1, ET-D4). No other pin changes; no sentinel is added because the loader is proven to keep `""`. The loader proof stays as a test so a Next upgrade that changes it fails here. The change touches `playwright.config.ts` and `e2e/support/**`, so it is a shared file (Rule 70.12). *If the false failures still occur with one endpoint, the cause is elsewhere (state in the shared LiteLLM item, see the restore note above), not the env.*

**Tests (ET1).**

- **T-ET1** (structure, reads files) `E2E_TABLE` differs from the default
  table name; no file under `e2e/`, `probe/` or `test/fixtures/` holds
  the default table name as a literal.
- **T-ET2** (integration) prepare, run on a table that holds a marker
  item: afterwards the table holds the default seed and not the marker;
  a second table that stands for the dev table still holds its marker.
- **T-ET3** prepare refuses a non-local endpoint and refuses any name other
  than `E2E_TABLE`, for example `bedrock-usage` or `bedrock-usage-probe-x`;
  no `DeleteTable` is sent.
- **T-ET4** the sweep, with an injected clock: of a stale test table, a
  young one and this run's own, only the stale one goes; tables named
  `bedrock-usage`, `bedrock-usage-e2e`, `bedrock-usage-probe-r5` and
  `bedrock-usage-testing` stay whatever their age; a non-local endpoint
  is refused.
- **T-ET5** `db:clean-test-tables`: the same rule; `--all` also deletes
  the young test table and still none of the others, and `--all` also
  refuses a non-local endpoint before any call.
- **T-ET6** `playwright test --list` loads the config with the default
  servers and with `E2E_SERVERS=dev`.
- **T-ET7** CI: the `e2e` and `e2e-dev` jobs are green without their
  create and seed steps. Ticked only after the user's push.

- **T-FU1-2** (unit test, `scripts/e2e-prepare-table.test.ts`) `e2eDynamoEndpoint`: an unset or empty `DYNAMODB_ENDPOINT` gives `http://localhost:8000` (a non-local value makes `e2eDynamoEndpoint` itself throw, since QW2, 2026-12-13; the old wording, "refused by the prepare step, T-ET3, not by this function", is superseded); `http://localhost:8010` and `http://127.0.0.1:8010` are returned as given; `e2ePrepareTarget` and the webServer endpoint agree for the same environment. The pinned server environment built by the config holds no `DYNAMODB_TABLE_NAME` other than `E2E_TABLE`. **Loader proof** (same file, a temp directory with a `.env.local` that names the pinned variables with other values, run through `loadEnvConfig` from `@next/env`): every variable the environment holds as `""` is still `""` afterwards and every non-empty pin keeps its value.

### The layout sweep (unit RV1)

`e2e/responsive-sweep.spec.ts` visits the pages of the layout inventory at
375, 768 and 1024, measures each, and saves a full-page screenshot. It is
skipped unless `E2E_SWEEP=1`, so CI time does not change. Run it alone,
headless, inside the e2e lock:
`E2E_SWEEP=1 pnpm test:e2e e2e/responsive-sweep.spec.ts`. Its output
(measurements and screenshots) goes to the run folder under `temp/`, never
committed (Design System — *Layout defects on small and medium screens*,
RV-D1, RV-D4, RV-D5).

### E2E without LiteLLM

CI's e2e job starts from a freshly seeded table (`pnpm db:create-table`,
`pnpm db:seed`) with **no stored LiteLLM connection**, so LiteLLM is _not
configured_ there (the base URL lives in the connection item; the e2e service
key alone is not enough) *(CI no longer seeds by hand: superseded 2026-12-02 by *E2E table* (ET-D1–ET-D5, unit ET1); e2e runs on its own table, `bedrock-usage-e2e`, which `pnpm test:e2e` recreates and seeds)*. Locally, a connection saved by an earlier run (the
`dev-login` spec stores one) persists in DynamoDB Local and hides that state.
Every page must render without a `5xx` or a console error when LiteLLM is not
configured: it shows "LiteLLM not configured" (Design System — _LiteLLM Page_, _States_; LiteLLM spec LD37). Before `ready`, when a change touches
a LiteLLM page or route, run the targeted specs; `pnpm test:e2e` recreates and seeds `bedrock-usage-e2e` itself, as CI starts (superseded 2026-12-02 by *E2E table* (ET-D2, ET-D3): the manual reset and seed commands are gone):

```bash
CI=1 pnpm test:e2e smoke responsive manage-pages
```

(Added 2026-11-17 after `main` e76e2e5 went red in CI: the Organisation route
called LiteLLM while no connection was stored.)

### Performance baseline (PERF-0)

`scripts/perf-baseline.ts` times the main read routes of a local production
server and writes `temp/perf/baseline-<UTC date>.md` (a table plus a
"Large-dataset checks" section). Timings are reported, never asserted
(Rule 60.24); call counts are the regression guard.

```bash
pnpm db:seed:large && pnpm db:seed:ranking   # either profile; the last one run wins
pnpm build && pnpm start                     # production build on :3000
# AUTH_SECRET must equal the secret the server runs with (export it from your env file)
pnpm perf:baseline
```

Sign-in: the dev login is refused on a production build (`NODE_ENV=production`),
so when `PERF_SESSION_COOKIE` is absent the script forges an Auth.js session
cookie with `AUTH_SECRET` and `internal-admin` roles (`scripts/lib/perf-session.ts`,
the technique of `e2e/support/session.ts`; the server verifies it as usual).
`AUTH_SECRET` is read from the environment only. To supply your own cookie
instead, load it from an env file or `read -s PERF_SESSION_COOKIE; export
PERF_SESSION_COOKIE` (`name=value`), never inline on the command line.

The run exits non-zero, and marks the row `FAILED`, if any cold or warm response
is not 2xx. "Cold" is the first request of this run; delete
`apps/dashboard/.next/cache` before starting the server for a true cold read.

Variables: `PERF_BASE_URL` (default `http://localhost:3000`), `DYNAMODB_ENDPOINT`
(default `http://localhost:8000`), `PERF_SAMPLES` (warm requests per route,
default 5). The script refuses a non-local DynamoDB endpoint or base URL (the
endpoint check reads only the script's own environment; it cannot see what the
server was started with, so start the server with the local endpoint too) and
never prints the cookie. The DynamoDB and LiteLLM call columns come from
`temp/perf/measured.json` when present, else `n/a`.

Refresh the call budgets (`test/call-budgets.ts`) from a measured run:

```bash
CALL_BUDGET_REPORT=temp/perf/measured.json pnpm exec vitest run --project integration apps/dashboard/app/api/__tests__/call-budget.integration.test.ts
```

Budgets only go down: a unit that lowers a route's calls lowers its row in the
same change; a raise needs a spec reason.

## Coverage

`pnpm test:coverage` uses `@vitest/coverage-v8` and writes `coverage/`
(gitignored): a `text` summary, an `html` report and `lcov.info`. It measures
the dashboard sources (`app`, `components`, `hooks`, `lib` and the root
`auth.ts`, `env.ts`, `proxy.ts`, `instrumentation.ts`), `packages/shared/src`,
`infra/{bin,lib}` and `scripts`; tests, `test/`, `e2e/`, `.next/` and
`cdk.out/` are excluded.

To compare coverage before and after a change to the tests, write the
JSON report to a folder of your own and keep the default reporters out
of the way:

    pnpm exec vitest run --coverage --coverage.reporter=json --coverage.reportsDirectory=temp/<run>/after-coverage

`coverage-final.json` lists the hits per statement, branch and function;
a removal of tests is safe for coverage when nothing with a hit before
has none after (implementation-phases — *Maintenance — test clean-up,
second pass*).

No threshold is enforced yet; CI measures and publishes coverage on every run (TH1-D1 below). Baseline at
`chore/test-structure` (2026-11-17, all three projects, 8020 tests):

| Statements | Branches | Functions | Lines |
|---|---|---|---|
| 93.70% | 86.54% | 93.29% | 94.85% |

A threshold, if one is added, starts from this baseline.

**CI (unit TH1, TH1-D1, 2026-12-15).** The `test` job runs the whole
suite once with `--coverage` (reporters `text-summary`, `lcov`,
`json-summary`), writes the four totals to the run's summary page and
uploads `coverage/lcov.info` as the `coverage-lcov` artifact (14 days),
also when tests fail. No threshold: a ratchet is a later decision, taken
from the published figures.

**Test clean-up figures (unit TH1, TH1-D2; review T6).** Measured
afterwards with `vitest list` (cases collected, all five projects), because
the clean-up did not record them:

| Point | Commit | Cases | Files |
|---|---|---|---|
| Before TC1 (route duplicates) | `543ee16~1` | 11,941 | 452 |
| After TC1 | `543ee16` (2026-11-24) | 11,679 | 452 |
| `main` at TH1 | 2026-12-15 | 16,334 | 607 |

TC1 removed 262 cases and no file. TS1 and TS2 changed run time, not cases;
their seconds were not recorded and are not reconstructed. The CI `test`
job took 13 minutes on 2026-12-15 (before coverage was added).
