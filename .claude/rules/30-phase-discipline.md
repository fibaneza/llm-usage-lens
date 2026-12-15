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

## Decided exceptions to the order

Each is a user direction, recorded with its date, reason and scope in
`docs/specs/2026-05-15-implementation-phases.md` (the named section); this
rule lists them, it does not restate them (Rule 00.4). The Phase 6 collector
*code* runs earlier (Round 5, 2026-12-01); its deploy stays last.

- **Phase 4.9b (tag coverage)** was deferred, did not block Phase 5 and was built 2026-12-15 (*Phase 4.9b*, TG-D1–TG-D3).
- **UI refresh — fluid workspace** may run before 4R.2–4R.5 and the LiteLLM units (2026-11-11; *Phase 5*).
- **UI refresh — compact workspace** (Slice A built, Slice B not) runs on `feature/ui-compact-workspace` and lands only after the user validates it in person (2026-11-15; *Phase 5*).
- **LiteLLM L1 and L2** may run in parallel with 4R.3–4R.5, in separate worktrees with disjoint file ownership; L3 and later keep their dependencies (2026-11-14; *LiteLLM units*).
- **Management improvements M0–M5** run before L7, L8 and the rest of Phase 5, one branch and squash commit per unit, later units merging `main` (2026-11-17, amended 2026-11-18; *Management improvements (units M0–M5)*).
- **Management improvements, round 3** (RF1 the refresh button, FX1, UP1, LP1, SI1, TP1, LP2) run now; PERF-0 to PERF-4 keep their place (2026-11-25; *Management improvements, round 3*).
- **Round 5** — four Phase 5 tasks and the Phase 6 collector code (no deploy) run now, in parallel, before L7, L8, PERF and the rest of Phase 5 (2026-12-01; *Round 5*).
- **Round 6** — P5A, P5R, P5C, P5J, P5W, PM1, PR1 (before CL4, 2026-12-09), CL6 (after PERF-1b and CL5) and PERF-1b run in parallel with L7 and L8; PERF-1b before PERF-0/1 because the collector's deploy waits for it; PERF-0 to PERF-4 then started 2026-12-09, in order (2026-12-01; *Round 6*, *Performance and caching*).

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
