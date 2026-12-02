# Run plan — layout defects on small and medium screens: find them with a Playwright sweep, then fix (units FR0, RV1)

Planner, 2026-12-03. Package: `temp/planner/responsive-fix/`. Nothing here
is built or tested, and the defect itself has not been seen by the
planner.

## 1. The ask

The user, 2026-12-03: "There is an css issue with rendering the page for
small and medium screens. Plan to fix it and sjould be good to debug it
with Playwright".

## 2. What the repository shows (read on `main` at `baf35df3`)

- The user named the team, user and LiteLLM pages (Q-RV-1); **what** is
  wrong there, and at which width, is not known.
- The member list (`components/litellm/team/MembersPanel.tsx`), read in
  the code, not seen: text does not wrap inside a cell, but a row is
  several lines by construction — the Member cell stacks name, address
  and "Not signed in yet", the Budget cell stacks amount and bar, the
  actions are a group of buttons, and TMV1 added two columns.
- Suspects from a text search of those pages' components (not findings;
  nothing was opened): fixed `w-64` in `components/teams/TeamDetailBody.tsx`
  and `components/litellm/organisation/OrgModelsTable.tsx`; `min-w-48`
  in `components/manage/users/LiteLLMUsersList.tsx`; two- and
  three-column `dl` grids with no breakpoint in the card views
  (`MembersPanel`, `KeysPanel`, `KeysTable`, `OrganisationSection`,
  `LiteLLMUsersList`, `OrgModelsTable`); and the tables below `md` do
  not share one pattern — only `TeamLeadsList` uses the card-row
  classes, the others their own.
- `apps/dashboard/e2e/responsive.spec.ts` visits the sidebar pages, My
  usage, Account and sign-in and asserts that the document does not
  scroll sideways, plus the gutters, the sidebar's form and a one-row
  header from 768.
- It visits no detail page, no edit page, no Settings or LiteLLM route
  tab and no open dialog, and it cannot see cut-off content, overlapping
  controls or a wrapped tab row.
- TL1, TMV1, AF1, DP1, PM1 and L8 changed tables and forms and were
  never opened in a browser locally.
- P5R (Round 6) covers part of this but waits for the weekly reset.

## 3. Decisions and questions

Agent decisions (reasons in `spec-changes.md`): **RV-D1** find before
fixing, with a sweep over every page at 375, 768 and 1024; **RV-D2** six
measured defect classes; **RV-D3** fixes use the primitives and tokens;
**RV-D4** each fixed class leaves a check in `responsive.spec.ts`, and
the sweep stays as a tool that CI skips; **RV-D6** the defect list is
shown to the user before components are edited.

The user's direction: **RV-D5** this unit may run the sweep and
`e2e/responsive.spec.ts` locally ("debug it with Playwright").

**Question for the user:**

- **Q-RV-1 — which page, on what screen, and what do you see?** For
  example "Team edit, on a tablet, the member table is cut off on the
  right". A photo is enough. Without an answer the sweep still runs over
  every page, and the list it produces is shown to you before anything
  is changed.
  **Answered 2026-12-03 (user): "Chech teams, user, litellm pages."**
  The user named page groups, not what is wrong. The sweep therefore
  runs in two stages (RV-D1): **stage A**, the team, user and LiteLLM
  pages — Usage: `/dashboard/teams`, `/dashboard/teams/[id]`,
  `/dashboard/users`, `/dashboard/team-usage`; Management:
  `/dashboard/manage/team`, `…/team/[teamId]`, `…/team/[teamId]/edit`,
  `…/users`, `…/users/[oid]`, `…/litellm` with each tab,
  `…/litellm/[tab]/[id]`, `…/organisation` — with their dialogs and
  sheets; every stage A screenshot is read, flagged or not. **Stage B**,
  all other pages, runs after the stage A fixes, if the weekly usage
  allows; otherwise it is P5R's first step.
  **And, the same day: "for example, the table with member, the rows are
  breaking in multiple lines and looks ugly".** This is defect class 7
  and rule **RV-D7** (a table row is one row: at most two text lines,
  one line of icon actions, the table scrolls inside its own wrapper).
  The member list of the Team page is checked first; the rule holds for
  every table of the stage A pages.

## 4. Units

| Unit | What | Session | After |
|---|---|---|---|
| FR0 | Spec text (`spec-changes.md` A1–A3), branch `docs/responsive-fix` | the coordinator | — |
| RV1 | The sweep, the defect list, the fixes, the checks | `litellm_worker` | FR0 |

`litellm_worker` holds P5A and P5R after the reset; RV1 gives P5R its
inventory. It goes ahead of the Round 6 tier 3 units. Weekly usage was 78
% on 2026-12-02: the coordinator decides whether RV1 starts now or after
the reset (§8).

## 5. Deliverables

- The sweep spec and its output in the run folder; `defects.md`.
- The fixes, one commit per defect class.
- The checks in `e2e/responsive.spec.ts`. T-RV1–T-RV9.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| RV1, part 1 (find) | The new `apps/dashboard/e2e/responsive-sweep.spec.ts`; `temp/run-rv1/` |
| RV1, part 2 (fix) | `apps/dashboard/e2e/responsive.spec.ts`; `docs/guides/testing.md` (one paragraph); **the component files that `defects.md` names**, confirmed by the coordinator against the active units before any is edited |

- The files of part 2 cannot be listed before part 1. The checkpoint
  after `defects.md` is where the coordinator settles ownership; a file
  another active unit owns waits for that unit or goes to it.
- Files on the E2E budget's shared list (`components/layout/**`,
  `components/ui/**`, `app/globals.css`): a fix there needs the
  coordinator's yes at the checkpoint, because it changes every page.
- ET1 (`bedrock_worker`) changes the e2e harness: RV1 merges `main`
  after ET1 lands, and the two never hold the e2e lock at once.

## 7. Tests

| Tests | Layer |
|---|---|
| T-RV1–T-RV5 | E2E, `responsive.spec.ts`, run locally by RV1 (RV-D5) and in CI |
| T-RV6 | The existing cases, unedited |
| T-RV7 | `playwright test --list` and one run without the variable |
| T-RV8 | E2E, `responsive.spec.ts`, on a seeded member with a long name, a long address, no sign-in and every action |
| T-RV9 | Component: the icon actions keep their accessible names |

No component test asserts a pixel size: a layout defect is proved in the
browser (Rule 60.24a, one layer per behaviour).

## 8. Orchestration

- Workflow: `workflow-litellm_worker.md`; the user's opt-in in the
  session.
- Agents: at most 5 started, 2 at once; sonnet.
- Browser runs: the sweep once (again only after a fix, for the pages
  fixed), `responsive.spec.ts` at red and at green. Each alone, inside
  the lock. Results, not logs: the worker reads the measurement file and
  the count lines.
- Screenshots: read only for the rows of `defects.md` and for the page
  the user names — a picture costs many tokens.
- Review: quality and the UI reviewer (which re-runs `responsive.spec.ts`
  only if the evidence is older than the last UI commit).
- Usage: about 4 points of the week by the Round 6 assumption (not
  measured); more if the sweep finds many defects. Above the caution
  tier the coordinator may run part 1 only (the list), and hold the
  fixes to the reset.

## 9. Guards and out of scope

- Nothing is hidden, shrunk below its token or given a per-page size to
  pass a check; no existing check is loosened.
- No behaviour, route, role or data changes.
- The sweep writes only under `temp/`; no screenshot is committed.
- Not in this unit: charts' drawn width, touch targets, reduced motion
  (P5R); the accessibility audit (P5A); widths above 1024.
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Q-RV-1 is answered (the team, user and LiteLLM pages). If you can
   say what looks wrong, or send a photo, the worker starts there.
3. In the `litellm_worker` session: the workflow opt-in and the `/goal`
   line (§11).
4. Look at the defect list when the coordinator shows it, and say
   whether your issue is on it.
5. Push `main` after the landing.

## 11. Goal lines

`/goal RV1 of docs/plans/20261203_responsive_small_medium_fix.md is ready: at a green branch gate with its handover sent`
