# Run plan — a simpler way to make a department: a new team may name a new department, and the Add account form asks each thing once (units FD0, DP1, AF1)

Planner, 2026-12-02. Package: `temp/planner/department-form/`. Nothing
here is built or tested.

## 1. The ask

The user, 2026-12-02: "In settings and create department, the form is
confusing and it could be simpler, no need to input many similar
information and also it creates a team auntomatically, is it department or
team creation?"

**The answer to the question.** It is neither. The form is **Add
account** in Settings → AWS accounts: it registers an AWS account for cost
collection. Department and team are two of its fields, and a name that
does not exist yet makes a department or a team without saying so. There
is no form that makes only a department.

## 2. What the repository shows (read on `main` at `06dcd653`)

- A department has no record. It is `departmentId` and `departmentName`
  on an AWS account record (Data Model — *Entity: AccountMeta*).
- `components/settings/AccountForm.tsx` shows four typed fields (AWS
  account ID, Account name, Department name, Team name) and, when the
  registry has departments, two more selects (Existing department,
  Existing team) that only fill the name fields. Six controls for four
  facts; three of the four are names.
- `POST /api/accounts` generates the ids from the names
  (`app/api/accounts/generate-ids.ts`) and reuses an id for an equal name.
- Management → Team → **New team**
  (`components/manage/TeamCreateDialog.tsx`, `POST /api/teams`) accepts
  only a `departmentId` that an AWS account already has; otherwise
  "Unknown department". `GET /api/access/org-units` lists departments from
  the account registry only.
- So a team in a new department needs an AWS account first, with a
  12-digit number and a team name the person does not want. That is the
  detour the user met.
- Who may: Add account is `internal-admin`; New team is `internal-admin`
  or `internal-org-admin`.

## 3. Decisions and questions

Agent decisions (reasons in the spec text, `spec-changes.md`):

- **DP-D1** no department record: a department exists while an AWS
  account or a created team is in it.
- **DP-D2** one function maps a department name to an id for accounts and
  teams; an equal name (case and outer spaces ignored) is the same
  department.
- **DP-D3** a new department never takes an id that an admin scope, a
  visibility entry or a group mapping still names.
- **DP-D4** accepted limit: two creates of one new name in the same
  instant.
- **DP-D5** (the user's decision, Q-DP-1 below) `internal-admin` and
  `internal-org-admin` may name a new department when they create or edit
  a team. Add account stays `internal-admin` only.
- **AF-D1–AF-D7** the Add account form: a title and a description that
  say what it does, four fields, Department and Team each one control
  with a **New…** choice, a status line that names what was made, help on
  Account name and Team, the same simplification in Edit account, no
  change to bodies, routes or roles.

**Questions for the user:**

- **Q-DP-1 — may an `internal-org-admin` also name a new department when
  making or editing a team?** This is a "who may do what" decision, so it
  is the user's. **Answered 2026-12-02 (user): "Yes".** The two roles
  that may create and edit a team may name a new department in the same
  request; the routes' existing role check is the whole gate. Before this
  a department could be made only by an `internal-admin`, through Add
  account.
- **Q-DP-2 — is a department with nothing in it needed?** This plan makes
  a department together with its first team or account, so there is no
  empty department and no department page. Default: not needed.

## 4. Units

| Unit | What | Session | After |
|---|---|---|---|
| FD0 | Spec text (`spec-changes.md` A1–A6), branch `docs/department-form` | the coordinator | — |
| DP1 | A new team may name a new department | `improvements_worker` | FD0, and TL1 (same files' neighbours, same session) |
| AF1 | The Add account form asks each thing once | `litellm_worker` | FD0, and TMV1 (same session) |

Both go ahead of the Round 6 units, as the fixes of 2026-12-01 do.

## 5. Deliverables

- **DP1.** `departmentIdFor` and the reserved ids; `POST /api/teams` and
  `PATCH /api/teams/[id]` with `departmentName`; `POST /api/accounts` on
  the same function; org-units with the created teams' departments; the
  **New department…** choice in New team and Team details.
  T-DP1–T-DP11.
- **AF1.** The Add account dialog and the Edit account sheet per AF-D1 to
  AF-D7. T-AF1–T-AF8.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| DP1 | `packages/shared/src/schemas/app-team.ts`; `app/api/teams/route.ts`, `app/api/teams/[id]/route.ts` and their tests; `app/api/accounts/generate-ids.ts` and `app/api/accounts/route.ts` (the id call only) with its test; `app/api/access/org-units/route.ts`, `app/api/__tests__/org-units.integration.test.ts`; `lib/data/access/app-teams.ts`; the new id function and the read of reserved ids; `components/manage/TeamCreateDialog.tsx`, `components/manage/team-edit/TeamDetailsPanel.tsx` and their tests; `e2e/team-create.spec.ts` |
| AF1 | `components/settings/AccountForm.tsx`, `AccountDialogs.tsx` and their tests; `e2e/settings.spec.ts` |

- AF1 touches no route and no file of DP1. `AccountRegistry.tsx` is not
  edited by either.
- DP1 follows TL1 in the same session; TL1 owns `TeamAdminsPanel.tsx` and
  `e2e/team-edit.spec.ts`, which DP1 does not edit.
- `test/route-registry.ts`: no new route, so no new line.

## 7. Tests

The ids and what each proves are in the spec text.

| Tests | Layer |
|---|---|
| T-DP1–T-DP5, T-DP7–T-DP9 | Integration, DynamoDB Local (the two team route files, the accounts route file, org-units). T-DP4 (the lead's `403`) and T-DP7 are security cases and stay complete |
| T-DP6 | Unit (the id function), one row per class |
| T-DP10 | Component. T-DP11: E2E, written and listed |
| T-AF1–T-AF7 | Component. T-AF8: E2E, written and listed |

## 8. Orchestration

- Workflows: `workflow-improvements_worker.md` (DP1),
  `workflow-litellm_worker.md` (AF1); each needs the user's opt-in in its
  session.
- Agents: DP1 at most 5 started, 2 at once; AF1 at most 3 started, 2 at
  once; sonnet.
- E2E: written and checked with `--list`; CI is the gate (user,
  2026-11-30).
- Review: DP1 quality with security scope (a write body, who may make a
  department, T-DP-T1) and the UI reviewer; AF1 quality and the UI
  reviewer.
- Usage: about 5 points of the week by the Round 6 assumption (not
  measured).

## 9. Guards and out of scope

- Who may add an account or create, edit or delete a team is unchanged.
  The only new ability is naming a new department with a team, for the
  two roles that may already create a team (user, 2026-12-02).
- AF1 changes no route, no body and no role.
- No department record, no department page, no rename, no merge, no
  delete of a department.
- A created team still cannot hold an AWS account.
- Not built: a claim that closes the same-instant race (DP-D4).
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Q-DP-1 is answered (yes). Answer Q-DP-2 only if the default is wrong.
3. Per worker session: the workflow opt-in and the `/goal` line (§11).
4. Push `main` after each landing.

## 11. Goal lines

`/goal <UNIT> of docs/plans/20261202_simpler_department_and_account_form.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` DP1 (`improvements_worker`) or AF1 (`litellm_worker`).
