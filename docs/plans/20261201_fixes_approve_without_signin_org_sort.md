# Run plan — fixes of 2026-12-01: approve without a sign-in, sort the Organisation tables (units FP0, AP1, OS1)

Planner, 2026-12-01. Package: `temp/planner/fixes-approve-sort/`. This
plan is executed by the coordinator and two workers; the planner builds
nothing.

## 1. The ask

The user, 2026-12-01:

1. "When adding a member to a team, i click on approve button. Got a
   message "this person has not signed in yet....". I dont care about that,
   i should be able to approve without waiting to the user to sign-in. It
   shouls display a confrim buttom and add the member to the team. I dont
   expected every user to log on this app but team lead should able to
   manager freendly the member of their team"
2. "In litellm organization, users should able to sort table data for any
   column"

## 2. What the repository shows (read on `main` at `d4931930`; nothing run)

**Approve.**

- The message is the specified behaviour, not a defect: Access Control —
  *Approve, a confirmation* (unit TM2) says "no candidate → … and no
  Approve button", and *Placing a person by hand* says a person who never
  signed in "cannot be a member yet, because a membership is stored under
  the identity" (the user's Q5 of 2026-11-18). The text is at
  `apps/dashboard/components/settings/access/AcceptInviteDialog.tsx:131`.
- The accept route (`app/api/teams/[id]/members/pending/[key]/accept/route.ts`)
  takes `{ oid }` only and requires a signed-in identity of the configured
  tenant (`findTenantIdentity`, `isBindableIdentity` in
  `lib/data/access/pending.ts`). With no tenant configured (password mode)
  the candidate list is always empty, so Approve can never succeed there.
- The app already stores a person before their first sign-in: unit UP2,
  *Identity at creation* (`createPasswordUser` in
  `lib/data/access/password-users.ts` writes the user record, the UPN
  reservation and a `local:` identity). The add-member route already adds
  such an identity by id.
- The first SSO sign-in already moves everything under a `local:` identity
  to the Entra id (`bindPasswordUserOnEntraSignIn` in
  `lib/data/access/sso-binding.ts`): tenant check, UPN equal to the
  reserved `expectedUpn`, never the `email` claim or a guest UPN. That is
  the Joiner's own condition for an invite.
- Password sign-in requires `status === "enabled"`
  (`lib/auth/password-credentials.ts:47`, `password-setup.ts:49`), so a new
  status fails closed.

**Sorting.**

- LiteLLM → Organisation has three tables, none sortable:
  `components/litellm/OrganisationSection.tsx` (*LiteLLM teams*, eight
  columns), `components/litellm/organisation/OrgModelsTable.tsx`
  (*Models*, five columns, a pinned "n more models" row) and the *Table*
  view of `components/litellm/organisation/OrgSpendPanel.tsx` (date, one
  column per series, Total).
- `components/tables/SortableHeader.tsx` is the project's sortable header
  (`aria-sort`, URL state through nuqs) and is used by eight other
  components.
  It keeps its state in the fixed URL keys `sort` and `dir`, so three
  tables on one page cannot share it as it is.
- The route already returns every row these tables show.

## 3. Decisions and questions

**The user's decision (2026-12-01).** Approve adds the person without a
sign-in, and the team lead may do it. It supersedes Q5 (2026-11-18) and
TM2's no-candidate rule; the spec text quotes the user.

**Agent decisions** (recorded with their reasons in the spec text,
`spec-changes.md`):

| Id | Decision |
|---|---|
| D-AP-1 | A person without a sign-in is stored as *Identity at creation* stores a password user, with `status: "no-sign-in"` and no credential; the membership sits under that id |
| D-AP-2 | The first SSO sign-in binds by the existing rule (D25); nothing new matches |
| D-AP-3 | A `local:` identity whose sign-in email equals the key is a candidate, so Approve works in password mode and after a removal |
| D-AP-4 | The body says `withoutSignIn`; the server decides again whether anybody matches |
| D-AP-5 | Refusals and their order; the caller's own key is refused |
| D-AP-6 | One transaction and one audit record (`affiliation.invite.accept`, `personCreated`) |
| D-AP-7 | What such a person is elsewhere: no sign-in, "Not signed in yet", a setup link only from an `internal-admin` |
| OS-D1 | Sorting happens in the browser on the rows already sent |
| OS-D2 | The one `SortableHeader`, with its own URL keys per table |
| OS-D3 | Order rules: missing values last, "No limit" largest, ties by name |
| OS-D4 | The "n more models" row stays last; colour marks stay with the model |
| OS-D5 | The card lists below `md` follow the order and get no control |

**Questions for the user — all answered 2026-12-01 (the user chose the
default each time): Q-AP-1 the lead too; Q-AP-2 yes; Q-AP-3 keep two
steps.** The questions as they were put:

- **Q-AP-1 — the accepted risk.** With nobody signed in, a member is
  identified only by the email a lead typed. A lead can so place a person
  who is not theirs; that person's LiteLLM spend then shows under the team
  and falls under its resets. Limits: one team per person, the first invite
  wins, one audit record, Move and Remove by the administrators. Default:
  **accept, for the lead and the two admin roles**, as the user asked. The
  alternative is to let only `internal-org-admin` and `internal-admin`
  approve without a sign-in.
- **Q-AP-2 — password users as candidates (D-AP-3).** On 2026-11-18 the
  user kept invites from binding on a password user's email at a password
  sign-in ("No, keep as today"). D-AP-3 does not bind at a sign-in; it lets
  an authorised caller approve by hand. Default: **yes**.
- **Q-AP-3 — one step instead of two.** "Add member" by email could make
  the person a member at once, with no invite row and no Approve. Default:
  **no**, keep the invite and the confirm the user described.

## 4. Units

| Unit | What | Session | Branch | After | Size |
|---|---|---|---|---|---|
| FP0 | The spec text (`spec-changes.md`, all of it) and the README row | the coordinator | `docs/fixes-approve-sort` | — | docs |
| AP1 | Approve without a sign-in | `improvements_worker` | `feature/approve-without-sign-in` | FP0 | medium to large |
| OS1 | Sort the three Organisation tables | `litellm_worker` | `feature/litellm-org-table-sort` | FP0 | small |

## 5. Deliverables

**AP1.**

- Shared schema: the accept body (`{ oid }` or `{ withoutSignIn }`), the
  user record status `no-sign-in`, the list status.
- The accept route and `lib/data/access/pending.ts`: the server's decision,
  the refusals, the one transaction; the candidates read with `local:`
  identities.
- The person record without a credential (in
  `lib/data/access/password-users.ts`, reusing the items of
  `createPasswordUser` except the setup link); Send setup link on such a
  record.
- The dialog, the member row, People, the user page and Settings →
  Password users texts.
- Tests T-AP1–T-AP11; the T-TM3 *none* case rewritten by the test engineer.

**OS1.**

- `SortableHeader` with optional URL key names.
- A pure sort function and the three tables' headers and order.
- Tests T-OS1–T-OS7.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| AP1 | `packages/shared/src/schemas/access-control.ts` (and its test); `app/api/teams/[id]/members/pending/[key]/**`; `lib/api/invite-accept.ts`; `lib/data/access/pending.ts`, `password-users.ts`, `password-credentials-store.ts` and their tests; `lib/manage/user-detail.ts`; `components/settings/access/{AcceptInviteDialog,MembersSection,PasswordUsersSection,access-error-message}*`; `components/manage/users/**` and `components/litellm/team/MembersPanel.tsx` only for the "Not signed in yet" text; `test/fakes/access-ui-stubs.ts`; `e2e/team-invite-approve.spec.ts`, `e2e/accept-invite.spec.ts` |
| OS1 | `components/tables/SortableHeader.tsx` (and its test); `components/litellm/OrganisationSection.tsx`; `components/litellm/organisation/{OrgModelsTable,OrgSpendPanel}.tsx` and their tests; new `components/litellm/organisation/sort.ts` and test; `e2e/manage-litellm.spec.ts` or `e2e/litellm-org-chart.spec.ts` (one of them, for T-OS7) |

AP1 and OS1 share no file. A file AP1's step-2 inventory finds outside its
row (a status switch elsewhere) is named in its handover.

**With the Phase 5 round** (`docs/plans/20261201_phase5_polish_phase6_collector.md`):

- P5S2 owns `components/manage/**`, `components/litellm/**` and
  `components/settings/**`; P5T edits the lines that format an instant in
  some of them. AP1 and OS1 touch files in those trees.
- Order: **OS1 goes first in `litellm_worker`'s queue (before P5L) and AP1
  first in `improvements_worker`'s queue (before P5T).** Both land before
  P5S2 starts, so P5S2 builds on them. If a Phase 5 unit has already
  started, the fix queues behind it and the second to land merges `main`;
  the edits are on different lines.
- The collector line (`bedrock_worker`) shares nothing with either fix.
  CL2 edits `packages/shared` in other files than AP1.
- FP0 and PC0 both edit Access Control, Design System and
  implementation-phases in different sections; the coordinator applies one
  after the other.

## 7. Tests

The ids and what each proves are in the spec text (`spec-changes.md`, A2,
A4, A5). Layers:

| Tests | Layer |
|---|---|
| T-AP1–T-AP4, T-AP7, T-AP8 (link) | Integration, DynamoDB Local: the accept route's own file and `pending.accept.integration.test.ts`. T-AP2 is a security table and stays complete |
| T-AP5 | Integration: the sign-in sync and binding tests (`sign-in-sync`, `sso-binding`) |
| T-AP6 | Unit and integration: the password credential and setup tests |
| T-AP8 (texts), T-AP9, T-AP10 | Component tests |
| T-AP11 | E2E, written and listed |
| T-OS1 | Unit: `sort.test.ts` |
| T-OS2–T-OS6 | Component tests |
| T-OS7 | E2E, written and listed |

The route-contract suite already covers the accept route (`401`, `403`
before parsing, `400`, `no-store`, one `denied` record); AP1 adds no route.

## 8. Orchestration

- FP0 first, by the coordinator. Then the two workers, in parallel: they
  share no file.
- Each worker runs its unit as a small workflow (the user's opt-in typed in
  the session): `workflow-improvements_worker.md` (AP1, at most 2 agents at
  once) and `workflow-litellm_worker.md` (OS1, at most 2).
- AP1 is tests first (Rule 70). Its one review includes a security-scope
  review: `quality-reviewer` on opus with security scope, plus the UI
  reviewer for the dialog. OS1: quality and the UI reviewer.
- E2E: specs are written and checked with `--list`; **CI is the e2e gate**
  (user, 2026-11-30). Each unit runs the full Vitest once at its final
  commit.
- Usage: 5-hour caution 80 %, freeze 90 %; weekly caution 85 %, freeze 95 %.

## 9. Guards and out of scope

- No permission changes: the accept row keeps its three callers; a
  credential is never written by Approve; a setup link stays with
  `internal-admin` and recent authentication.
- The bind keys do not change: never the `email` claim, never a guest UPN.
- No LiteLLM write and no LiteLLM call in the approve. LiteLLM's own rule
  "The person has not signed in to LiteLLM yet" (adding a member to a
  LiteLLM team on an SSO-enabled LiteLLM) is unchanged and out of scope.
- No email is sent to the person.
- Not built: making a member in one step from "Add member" (Q-AP-3); a
  lead deleting a person record; a sort control for the card lists below
  `md`; server-side sorting; sorting on other LiteLLM tabs.
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Q-AP-1 to Q-AP-3 are answered (§3); nothing more is needed.
3. Per worker session: the workflow opt-in and the `/goal` line (§11).
4. Push `main` after each landing; CI is the e2e gate.
5. After AP1: add an email to a team, approve it and check the member row.
   After OS1: click the headers on LiteLLM → Organisation.

## 11. Goal lines

`/goal <UNIT> of docs/plans/20261201_fixes_approve_without_signin_org_sort.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` AP1 (`improvements_worker`) or OS1 (`litellm_worker`).
