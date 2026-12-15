# Rule 30 — Phase discipline

Source: `docs/specs/2026-05-15-implementation-phases.md`.

## Build order (strict)

```
1 Foundation → 2 Layout Shell (2.1 → 2.3, in order)
  → 3 Data Layer (3.1 → 3.3, in order)
    → 4 Pages (4.1 → 4.9, in order)
      → 4R Access & Platform (RP → R1 → R5, in order)
        → LiteLLM units (L0–L8; L3b and L3c between L3 and L4)
          → 5 Polish & Accessibility
            → 6 AWS Lambda Collector
```

(Superseded 2026-12-01 for the Phase 6 collector *code* by the Round 5
exception below: it runs in parallel with Phase 5; its deploy stays last.)

Phase 4.9b (tag coverage) was deferred and did not block Phase 5; its data
path was specced and it was built on 2026-12-15 (implementation-phases —
*Phase 4.9b*, TG-D1–TG-D3).

The Phase 5 *UI refresh — fluid workspace* task may run before Phases 4R.2–4R.5
and the LiteLLM units at the user's direction (decided 2026-11-11;
implementation-phases — *Phase 5*). The rest of Phase 5 keeps its place.

The Phase 5 *UI refresh — compact workspace* task (Slice A built, Slice B
not) may likewise run before the rest of Phase 5, on
`feature/ui-compact-workspace`, at the user's direction (decided 2026-11-15;
implementation-phases — *Phase 5*); it lands only after the user validates
the UI in person.

LiteLLM units L1 and L2 may run in parallel with Phases 4R.3–4R.5 at the
user's direction (decided 2026-11-14): they need only 4R.1–4R.2 and the
Phase 4.9 Settings shell. L3 and later keep their dependencies (L3 needs
4R.3; L4 needs 4R.3 and 4R.4). Parallel runs use separate worktrees with
disjoint file ownership (implementation-phases — *LiteLLM units*).

The management-improvements units M0–M5 (sixteen user requests, unit M4 —
budget reset requests — first) run before L7, L8 and the rest of Phase 5 at
the user's direction (decided 2026-11-17: "all sixteen items run now";
implementation-phases — *Management improvements (units M0–M5)*, run
directions). They keep one branch and one squash commit per unit; M4 lands
next and every later unit merges `main` (amended 2026-11-18: "land M4
first" is superseded because M0 and M1 had already landed).

The Phase 5 **PERF-R** task (the refresh button) may run before the rest
of *Performance and caching*, as unit RF1 of *Management improvements,
round 3*, at the user's direction (decided 2026-11-25: "a button to reload
data/sync in all Usage and Management pages"; implementation-phases —
*Management improvements, round 3*). PERF-0 to PERF-4 keep their place (superseded
2026-12-01 for PERF-1b only, by the *Round 6* paragraph below: the user directed it
ahead of PERF-0 and PERF-1 because the collector's deploy waits for it). The
round's other units (FX1, UP1, LP1, SI1, TP1, LP2) run now at the same
direction.

**Round 6** (user, 2026-12-01: "Plan the next round from what is still
open …"): the remaining Phase 5 units (P5A, P5R, P5C, P5J, P5W), unit PM1,
PR1 (after CL4; amended 2026-12-09, user: before CL4, System Architecture PR1-D1), CL6 (after PERF-1b and CL5) and the Phase 5 **PERF-1b**
task may run in parallel with LiteLLM units L7 and L8, and PERF-1b before PERF-0 and PERF-1, at the user's direction
(implementation-phases — *Round 6*). PERF-0, PERF-1, PERF-2, PERF-3 and
PERF-4 keep their place and ~~still wait for the user~~ *(started
2026-12-09, user: "Do 1 to 6", the PERF units being item 5; built in order
PERF-0 → PERF-4, implementation-phases — *Performance and caching*)*.
Reason (Rule 00.3): PERF-1b is a dashboard-side index change the collector's
deploy waits for; PERF-0 and PERF-1 are caching work with no such
dependency; L7 and L8 touch files disjoint from the Phase 5 units, except Management →
Team, where L8's control and the Phase 5 units meet; the second to land
merges main.

Four Phase 5 tasks — Label in Name on the shell, the app-wide Sydney
time display, `ErrorBoundary` per section and the empty states — and
the **Phase 6 collector code** (the package, the pipeline, the source
adapters against captured simulator data, the writer, a local run and
the stack definition, with no deploy) run now, in parallel, before L7,
L8, the PERF units and the rest of Phase 5, at the user's direction
(decided 2026-12-01: "Phase 5 polish (error boundaries, empty states,
WCAG 2.5.3 shell fix, AEDT display) and Phase 6 collector code in
parallel"; implementation-phases — *Round 5*). Deploying the collector,
the AWS account set-up and the switch to the live table keep their
place: last, and the user's actions.

## Rules

1. **Do not start a phase whose dependencies are unmet.** Run `/phase-status`
   first; if blocked, surface it and stop.
2. **Components are built where first needed** and reused later. Do not
   speculatively build components for a future page.
3. **Each phase has a "Verify" checklist in the spec.** Complete it before
   moving on. Use `/verify-phase <n>`.
4. **Phase 4 sub-phases are independently deliverable** — one page at a time.
   Do not combine 4.x sub-phases in a single PR unless explicitly asked.
5. **Phase 6 (the Lambda collector) is last.** *Amended 2026-12-01
   (user): the collector's code may be built earlier, against captured
   simulator data and DynamoDB Local; nothing is deployed.* The dashboard
   is developed against DynamoDB Local + seed scripts until then.
6. **Repo state is not recorded here.** Run `/phase-status` before starting
   work — it checks the task and Verify checkboxes in
   `docs/specs/2026-05-15-implementation-phases.md` against the repo and
   `git log`.

## Branching & pull requests

> See [Rule 31](31-github-flow.md) for the overall GitHub Flow convention; the naming below is a specialisation of it.

Each phase ships on its own branch (in a worktree) and lands on `main` as one
local squash-merge (Rule 31, *Integration workflow*) — `main` never receives
direct work commits.

1. **One `feature/` branch per phase.** Branch from an up-to-date `main` at the
   start of a phase, named `feature/phase-<n>-<slug>` (e.g.
   `feature/phase-1-foundation`). Phases that are split into sub-phases each get
   their own branch per sub-phase — `feature/phase-2.1-shell-nav`,
   `feature/phase-4.1-overview`, etc. (Rule 30.4 — one sub-phase per PR).
2. **A phase's tasks are commits on that branch**, each following Conventional
   Commits (commitlint).
3. **Merge only on a passing checklist.** Run `/verify-phase <n>` first; squash-merge
   into local `main` (or mark an optional PR ready) only when the phase's
   "Verify" checklist passes. CI-dependent bullets stay unticked until the user
   has pushed and CI is green.
4. **One phase (or one sub-phase) per branch and squash commit.** Phase 2 (2.1–2.3), Phase 3
   (3.1–3.3), and Phase 4 (4.1–4.9) are split into independently deliverable
   sub-phases — never bundle multiple phases or sub-phases into a single branch
   or squash commit.
5. **Never commit work directly on `main`, and never push.** `main` changes
   only through local squash-merges (Rule 31); pushing is the user's action.
