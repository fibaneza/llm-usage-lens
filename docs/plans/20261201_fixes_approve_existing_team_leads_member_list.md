# Run plan — fixes of 2026-12-01, second set: approve a person the app already holds, team leads from the member list, the Team page member list (units FQ0, AP2, TL1, TMV1)

Planner, 2026-12-01. Package: `temp/planner/fixes-team-people/`. This plan
is executed by the coordinator and two workers; the planner builds nothing.

## 1. The ask

The user, 2026-12-01, four messages:

1. "Still I can't add an existing app user to the team, the message
   display to input a optional name, but the error is "this changed since
   you load it, or it clashes with a existing entry. Reload and try
   again". The user I am tryig to add is one imported via sync from
   litellm, and I am trying to added to a new and empty app team."
2. "in teams edit, the option of add amin, it should allow to upgrade an
   existing member from regular to admin or team lead. at the moment I
   have to insert manually the emaill, I would like to easy select a
   member and enrolled to admin, dunno, maybe displaying all user and then
   pick one and upgrate to admin, of using a dropdown, or move from left
   to rigth. also it should allow me to downgrade to regular user."
3. "remove the cancel invitationwhen upgrading a user to admin, nothing
   about invitation, just straight forward change"
4. "also, in the teams management page, in member section, I would like
   to see the role for each memeber, option to sort data, and the date on
   join, plus spents"

## 2. What the repository shows (read on `main` at `899d0b89`; nothing built or tested)

**The approve failure.**

- The sentence is the catch-all for code `CONFLICT`
  (`components/settings/access/access-error-message.ts`).
- The dialog shows the name field only when the candidates read is empty
  (`AcceptInviteDialog.tsx`). The route then decides again that nobody
  matches (`findKeyMatches`) and calls `acceptPendingInvite` with
  `withoutSignIn` (`lib/data/access/pending.ts`).
- That write is one transaction which creates a new person
  (`noSignInPersonItems` in `lib/data/access/password-user-items.ts`). It
  is refused when any of these already exists for the address: the user
  record `LOCALUSER#{email}`, the reservation `SSOEXPECT#UPN#{email}`, or
  the claim `USAGEKEY#{email}`; or when the invite changed. Every one of
  them maps to `CONFLICT` with no sentence of its own
  (`commitAudited` in `lib/data/access/store.ts`).
- Candidates are found by walking **identity records** (`visitBindable`).
  A person held only in a user record is invisible to it.
- Such people exist by the spec: Access Control — *Identity at creation*
  (unit UP2, landed 2026-12-01 02:51 AEDT) says "A password user created
  before this unit appears in the people list at their first sign-in, as
  before; nothing is backfilled." The LiteLLM sync reads user records as
  well as identities (`lib/data/access/litellm-sync-people.ts`), so it
  lists and links such a person: "imported via sync".
- **Not confirmed on the user's data.** The local table the planner could
  read holds no people (an e2e run reset it at 02:57 UTC), so the failing
  records are somewhere the planner cannot see. The cause above is the
  one the code and the spec support; AP2's first step reproduces it, and
  its second part gives every refusal its own sentence and reason, so a
  different cause would show itself.

**Team leads.**

- Team edit → Team admins is `components/settings/access/TeamAdminsSection.tsx`
  (also used in Settings → Access). It has one field, "Work email or
  UPN", and always sends `{ emailOrUpn }`, which the route turns into a
  pending item: "is pending and becomes an admin at their first sign-in",
  with a **Cancel invite** row.
- The route already grants at once when it is given an id
  (`lib/api/admin-scope-routes.ts`: `{ oid }` → `grantAdminScope`), and
  already revokes (`DELETE …/admins/[oid]` with the version). So choosing
  a member needs no new route and no new permission.

**The Team page member list.**

- `components/litellm/team/MembersPanel.tsx` shows Member, Spend, Budget,
  Actions; no role, no join date, no sorting.
- The membership item has `createdAt`; a team lead is an admin scope on
  the team. `components/tables/SortableHeader.tsx` takes its own URL keys
  since unit OS1.

## 3. Decisions and questions

**The user's decisions (2026-12-01).** A member is made a lead by picking
them, with no invitation step; a lead can be made a regular member again;
the member list shows role, join date and spend and can be sorted.

**Agent decisions** (with their reasons in the spec text):

| Id | Decision |
|---|---|
| D-AP2-1 | A user record keyed by the invite key is a match, with or without an identity record |
| D-AP2-2 | The approve restores the missing identity record in its one transaction; nothing else is backfilled |
| D-AP2-3 | Each refusal of the approve has its own sentence; the catch-all is never shown for it |
| D-AP2-4 | The denied record carries the reason |
| D-TL-1, D-TL-2 | One list of members and leads with one button per person; a confirmation only when a lead is made a regular member |
| D-TL-3 | No action on a lead managed in Entra or on the caller's own row |
| D-TL-4 | The two admin roles can also search all people |
| D-TL-5 | No new lead invitations for a team; existing ones stay cancellable; the email field stays only in Settings → Access |
| TMV-D1–D6 | Columns, Sydney date, the spend the row already has, sorting in the browser, role shown not changed |

**Questions for the user** (the default applies until answered):

- **Q-F2-1 — is this the failing person?** In Settings → Access →
  Password users, is the person listed, while Users → People does not
  show them? If yes, the cause in §2 is confirmed. If no, AP2 still runs:
  its sentences will name the real cause on the next try.
  **Answered 2026-12-01 (user): "Yes, that's it".** The person is in
  Password users and not in People: a user record with no identity
  record, the case of §2. It is the user's observation of the two lists,
  not a reproduction; AP2's first step still reproduces it (T-APH-1)
  before any code changes, and the other refusal rows are still built.
- **Q-F2-2 — inviting a lead by email (D-TL-5).** Default: **removed from
  Team edit**; a person with no record is added to the team first, then
  made a lead. The email field stays in Settings → Access for department
  scopes. The alternative is to remove it there too.
- **Q-F2-3 — confirm when a lead becomes a regular member (D-TL-2).**
  Default: **one confirmation**, as Revoke has today. The alternative is
  no confirmation.

## 4. Units

| Unit | What | Session | Branch | After | Size |
|---|---|---|---|---|---|
| FQ0 | The spec text (`spec-changes.md`), the README row | the coordinator | `docs/fixes-team-people` | — | docs |
| AP2 | Approve a person the app already holds | `improvements_worker` | `fix/approve-existing-person` | FQ0 | medium; security-scope review |
| TL1 | Team leads from the member list | `improvements_worker` | `feature/team-leads-from-members` | AP2 | small to medium |
| TMV1 | Team page member list: role, joined, spend, sorting | `litellm_worker` | `feature/team-members-role-joined-sort` | FQ0 | small to medium |

## 5. Deliverables

- **AP2.** The match predicate with the user record; the restore in the
  accept transaction; the refusal sentences and reasons; the dialog's
  texts. T-APH-1–T-APH-8.
- **TL1.** The Team leads list with its buttons, the search for the two
  admin roles, the removal of the email field from Team edit, the legacy
  invitations row. T-TL1–T-TL8.
- **TMV1.** `role` and `joinedAt` on the member rows, the two columns,
  the sort function and headers, the cards. T-TMV1–T-TMV7.

## 6. Ownership and overlaps

| Unit | Owns |
|---|---|
| AP2 | `app/api/teams/[id]/members/pending/[key]/**`; `lib/api/invite-accept.ts`; `lib/data/access/pending.ts`, `password-user-items.ts` and their tests; `components/settings/access/{AcceptInviteDialog,access-error-message}*`; `e2e/team-invite-approve.spec.ts` |
| TL1 | `components/settings/access/TeamAdminsSection.tsx` and its test; new files beside it; `components/manage/team-edit/TeamAdminsPanel.tsx`; `components/settings/access/access-queries.ts` (one query, if needed); `e2e/team-edit.spec.ts` |
| TMV1 | `components/litellm/team/MembersPanel.tsx` and its test; a new `components/litellm/team/member-sort.ts` and test; the route and data function that feed the member rows (named by the unit's step 2); the shared schema of that row; `e2e/manage-team.spec.ts` |

AP2 and TL1 are in one session, in order; both touch
`components/settings/access/` in different files. TMV1 shares no file with
either. `lib/api/admin-scope-routes.ts` is not edited by any unit.

**With Round 6** (`docs/plans/20261201_round6_phase5_rest_prereqs_l7_l8.md`):
these fixes go first in both queues: `improvements_worker` **AP2 → TL1**,
then PERF-1b …; `litellm_worker` **TMV1**, then PM1 …. If a Round 6 unit
has already started, the fix queues behind it. L7 later edits
`components/litellm/team/KeysPanel.tsx`, not the member panel. P5A and P5R
edit lines in many components and merge `main` if these land first.

## 7. Tests

The ids and what each proves are in the spec text.

| Tests | Layer |
|---|---|
| T-APH-1–T-APH-6 | Integration, DynamoDB Local (the accept route's file and `pending.accept.integration.test.ts`). T-APH-5 and T-APH-6 are security tables and stay complete |
| T-APH-7 | Component. T-APH-8: E2E, written and listed |
| T-TL1–T-TL5 | Component. T-TL6: the existing route tests, unedited. T-TL7: integration (`sso-binding`). T-TL8: E2E |
| T-TMV1 | Integration (the route that feeds the rows). T-TMV2–T-TMV4, T-TMV6: component. T-TMV5: unit. T-TMV7: E2E |

## 8. Orchestration

- FQ0 first. Then `improvements_worker` (AP2, then TL1) and
  `litellm_worker` (TMV1) in parallel.
- Each unit runs as a small workflow with the user's opt-in:
  `workflow-improvements_worker.md`, `workflow-litellm_worker.md`. Tests
  first (Rule 70).
- Reviews: AP2 with security scope and the UI reviewer; TL1 and TMV1
  quality and the UI reviewer.
- E2E: written and checked with `--list`; CI is the gate. Each unit runs
  the full Vitest once at its final commit.
- Usage: three units, about 8 points of the week by the assumption of the
  Round 6 plan. They come out of the same budget, so Round 6's tier 3
  starts later.

## 9. Guards and out of scope

- No permission changes: who may approve, grant or revoke is as today.
- AP2 writes no credential, status, setup link or reservation; it creates
  no second person for an address that has a record.
- No refusal names another person or address.
- TL1 adds no route and does not write the LiteLLM team's own admins.
- TMV1 computes no new figure and makes no new LiteLLM call; role and
  join date are never cached.
- Not built: a backfill of identity records for all older users; a dual
  list or drag and drop; changing a role from the Team page member list;
  server-side sorting.
- No agent merges, pushes, deploys or weakens a test.

## 10. The user's actions

1. Tell the Coordinator to check the relay.
2. Q-F2-1 is answered (yes). Answer Q-F2-2 and Q-F2-3 (§3), or let the
   defaults stand.
3. Per worker session: the workflow opt-in and the `/goal` line (§11).
4. Push `main` after each landing.
5. After AP2: approve the same person again. After TL1: make a member a
   lead and back. After TMV1: sort the member list.

## 11. Goal lines

`/goal <UNIT> of docs/plans/20261201_fixes_approve_existing_team_leads_member_list.md is ready: at a green branch gate with its handover sent`

with `<UNIT>` AP2 or TL1 (`improvements_worker`), or TMV1 (`litellm_worker`).
