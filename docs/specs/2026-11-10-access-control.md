# Access Control Spec — Roles, Scopes and Membership

**Status:** adopted 2026-11-10 (unit R0). Implemented by Phase 4R sub-phases
RP and R1–R5 (Implementation Phases — *Phase 4R*). This spec replaces the
v1 rule "every signed-in member reads everything" in System Architecture
*Authentication & Access*; the Data Model and Design System point here.
Items marked **(user)** need the user's confirmation before production.

## Overview

Access is role-based and scope-limited, with identity from Microsoft Entra
ID or, until SSO is approved, from admin-managed password users (*Pre-SSO
mode*, amended 2026-11-14). Every decision is enforced on the server by one policy module, and every
change is audited. The model follows LiteLLM's user-management hierarchy,
role-based access, JWT team mapping and inheritance (docs.litellm.ai —
*User Management Hierarchy*, *Role-based Access Control*, *JWT-based Auth*,
*Access Management — Overview* and *Inheritance*) and defines what those
pages leave unstated: SSO-versus-UI precedence and empty groups.

**Principles:** least privilege and deny-by-default for data, separation of
duties, joiner-mover-leaver handling, periodic access review, a controlled
break-glass account. They align with ISO/IEC 27001:2022 Annex A 5.15–5.18
and 8.2 and NIST SP 800-53 AC-2, AC-5, AC-6 and AU-2 (alignment, not a
certification claim).

## Environment

`APP_ENV` (`dev` | `prod`) is a required, Zod-validated variable in `env.ts`
and the **only** switch for environment-dependent controls: every rule in
this spec stated "in `prod`" keys on `APP_ENV=prod` (Entra or the master
user required — *Pre-SSO mode*; ~~TOTP for the master user~~ (removed 2026-11-27, D38), the per-user approval gate, `AUTH_ACCESS_MODE=enforce`
only, the legacy `Admin` alias removed). A deployed `dev` task runs `next
start` and therefore has `NODE_ENV=production`; `NODE_ENV` checks stay as an
additional floor for the dev-only login, never as the environment switch.
Unset or invalid `APP_ENV` fails env validation. `AUTH_SECRET` is required in
every environment (user, 2026-11-15): there is no per-process random fallback
for the list-cursor signing key, and env validation fails startup without it
(Rule 60.19).

## Hierarchy

Organization → Department → Team → User (LiteLLM's Organization → Team →
Internal User, without keys). A **team** is one AWS member account; a
**department** is LiteLLM's organization level. *Amended 2026-11-17
(management improvements D5, agent decision): a team may also be a
**created app team** with no AWS account (`AppTeam`, *Data model
additions*), created by `internal-admin` or `internal-org-admin` (D6, user).
It belongs to one department and takes members, admin scopes, visibility
and a LiteLLM team link like any team; it has no Bedrock cost.* Permissions are evaluated
top-down and a child level can only **narrow** its parent (*Visibility and
inheritance*).

## Roles

Values are lower-kebab-case, case-sensitive, and live only in
`apps/dashboard/lib/auth/` (Rule 50.3). Entra app-role values carry the
`internal-` prefix.

| Role | Kind | LiteLLM analogue | Source | Reads | Writes |
|---|---|---|---|---|---|
| `internal-admin` | Global; a small named group (≥ 2 people) plus the master user | `proxy_admin` | Entra app role; in-app grant by an `internal-admin`; the master user | Everything | Everything: any team, any user, all configuration. **Only role that grants or revokes `internal-admin` and `internal-org-admin`** |
| `internal-org-admin` | Global | — (between `proxy_admin` and `org_admin`) | Entra app role, or in-app grant by an `internal-admin` | Every team and department | Admin scopes, members, moves and visibility in **any** team or department. **No configuration**, except the LiteLLM operation toggles (incl. reset) and team links (LiteLLM spec LD24; user, 2026-11-16, extending D14); also creates app teams and creates, approves and removes LiteLLM user links, never on themselves (user, 2026-11-17, management improvements D6, D16); no global-role grants |
| `internal-auditor` | Global | `proxy_admin_viewer` | **Entra app role only** | Everything, read-only, incl. the audit log and access review; never key values or secrets | Nothing — every write returns `403` |
| `internal-viewer` | Global; **the default** | `internal_user` | Entra app role, or the default | Own usage (*My usage*); their member team as visibility allows | Nothing |
| `internal-team-admin` | Scoped: **one or more** teams and/or departments, each a separate admin scope | `team_admin` (team scope), `org_admin` (department scope) | UI or SSO group mapping | Everything in its scopes | Members, team-scope admin grants (never on themselves) and visibility in its scopes; with a department scope also moves between that department's teams and the department cap |
| member (no role value) | A plain affiliation to one team | team role `user` | UI or SSO group mapping | The team, as visibility allows | Nothing |

**Configuration** (only `internal-admin`): group mappings, account CRUD
(Phase 4.9), the per-user approval, password users and the password
sign-in switch, the LiteLLM gateway configuration, connection and
edition, LiteLLM team creation, audit retention, identity links. The
LiteLLM operation toggles and team links are also writable by
`internal-org-admin` (LiteLLM spec LD24; user, 2026-11-16). *Amended
2026-11-17 (user, management improvements D16):* within identity links,
the **LiteLLM user link** (`litellmUserId`) is also writable by
`internal-org-admin`; the usage identities and aliases stay
`internal-admin` only (agent decision: the user's answer was about the
LiteLLM link of item 13). App team creation is not configuration: it is a
team write for `internal-admin` and `internal-org-admin` (D6, user).
*Amended 2026-11-18 (user, unit LW1):* create-and-link of a LiteLLM user
(`createUser`, D16) is available only on OSS and only when SSO is not
enabled ("only when SSO is not enable"); with SSO enabled
`POST /api/litellm/users` answers `403 OPERATION_UNAVAILABLE` (LiteLLM
spec — *`createUser`*).

- **Union.** Effective permission = global role grants ∪ admin-scope grants,
  then narrowed by inheritance.
- **Effective roles (B1, 2026-11-15).** A caller's effective global roles are
  the session role claim ∪ the caller's in-app `ROLEGRANT#` items, read per
  request and never cached (Enforcement item 4). Every check that reads a
  global role (`requireAdmin`, `requireAdminOrAuditor`, `isAdmin`, the
  Settings capabilities) uses the effective set, so a password or Entra user
  holding an in-app `internal-admin` grant reaches the configuration routes.
- **Separation of duties.** `internal-auditor` comes only from Entra, so no
  in-app administrator can create or remove an auditor, and an auditor cannot
  write.
- **In-app global-role grants** (`internal-admin`, `internal-org-admin`):
  only an `internal-admin` makes or revokes one (others `403`); each needs a
  sign-in within the last 15 minutes (*Recent authentication*, D28) — else
  `403 REAUTH_REQUIRED` — and a written reason; each is audited (`role.grant` / `role.revoke`) and emits an id-only
  security event the DashboardServiceStack alarms on; the access review shows each grant's
  source (`entra` | `app` | `master`). The last in-app `internal-admin` cannot be
  revoked (`409`; atomic, *Enforcement* item 8). Removing the Entra role does not remove an in-app grant;
  the access review flags it.
- **Group mappings never target a global role** (rejected by the schema).
- **Migration.** The legacy value `Admin` is an alias of `internal-admin`
  until `AUTH_ACCESS_MODE=enforce` in `prod`, then removed. No `Lead`,
  `Viewer` or `Auditor` app roles are created.

## Identity, SSO mapping and defaults

**Stable identity.** Users are keyed by the token's `oid` with `tid`;
`email` and `preferred_username` (UPN) are display attributes. `auth.ts`
Zod-parses `oid`, `tid`, `roles` and `groups` into the JWT and
`session.user`. **Fail closed:** a missing `oid`, a foreign `tid`, or a
`roles`/`groups` claim that is present but not an array means no session.
The **identity record** `oid → { tid, email, upn, displayName, lastSignInAt,
lastSeenRoles[] }` (lower-cased `email`/`upn`) is upserted at each sign-in. **Amended R1 (2026-11-10):** the item also carries `authMethod` (`entra` | `master` | `local` | `password`, `password` amended 2026-11-14) and `version`; the master user's item carries the lockout fields; an identity upsert that fails fails the sign-in (fail closed). **Amended R2 (2026-11-12):** the item also carries the optional flags `ambiguousMembership` and `groupsOverage`, set and cleared by the sign-in resolution below.

**Entra configuration** (user action; steps in `docs/guides/auth-setup.md`):
"Assignment required?" = Yes; security groups assigned to the app roles
(placeholders `llm-usage-lens-admins`, `-org-admins`, `-auditors`, `-users`);
group-to-app-role assignment needs Entra ID P1/P2 and direct (not nested)
membership; the `groups` claim restricted to **"Groups assigned to the
application"** (object IDs; keeps tokens under the overage limit);
Conditional Access (MFA or compliant device).

**Default role.** A missing or empty `roles` claim, or only unknown values
(Entra's "Default Access" assignment emits no `roles`), means
**`internal-viewer`**. Unknown values never grant anything.

**Group mapping** (Settings; `internal-admin` only; audited):
`{ groupId, target: { type: "team" | "department", id }, scopedRole:
"internal-team-admin" | "member" }` — LiteLLM's `team_ids_jwt_field` plus
team-role assignment. `member` targets must be teams.

**Resolution at every sign-in** (deterministic):

1. Take the token's groups that have a mapping.
2. **No mapped groups, empty or absent claim** → no SSO items. A
   UI-sourced member affiliation is kept; otherwise **no team, and the user
   is `internal-viewer`** (*My usage* and "Ask your team lead for access").
3. **Admin-scope mappings** → every mapped target becomes an SSO-sourced
   admin scope (several allowed). The sync adds and removes SSO-sourced
   scopes to match the mapped groups exactly; UI-sourced scopes are never
   touched. Audited, actor `system`.
4. **Member mappings, one target** → SSO member affiliation, replacing a
   UI-sourced one (audited, actor `system`).
5. **Member mappings, several targets** → ambiguous: none applied (fail
   closed), only a UI-sourced affiliation kept, user flagged in Settings.
   Ambiguity never blocks admin scopes.
6. **Group overage** (`_claim_names`/`hasgroups` instead of `groups`) →
   treated as case 2 plus a flag; SSO-sourced admin scopes are suspended
   until a sign-in with a full claim. v1 makes no Microsoft Graph call.
   **Amended R2 (2026-11-12):** the flag is `groupsOverage` on the identity
   record. During overage no scope item is written or deleted — this
   includes binding a pending admin-scope invite, which stays pending until
   a sign-in with a full claim (pending member invites still bind; clarified
   2026-11-14); an
   SSO-sourced scope counts as suspended while the flag is true (one
   predicate in `packages/shared`), which the policy module enforces from
   4R.3. Ambiguity (case 5) sets `ambiguousMembership` the same way.

**One item per scope key (amended R2, 2026-11-12).** An SSO mapping onto an
existing UI-sourced admin scope overwrites it with `source: "sso"`; removing
the mapping later deletes the item. A sign-in's changes, flag updates and
their audit items are one `TransactWriteItems`; a sign-in whose
synchronisation fails gets no session (fail closed).

**Precedence: SSO-sourced > UI-sourced > none, per item** (the member
affiliation and each admin scope). A UI change to an SSO-sourced item
returns `409 MANAGED_BY_SSO`; change it in Entra. UI-sourced admin scopes
may sit alongside SSO-sourced ones and persist across sign-ins.

**Timeliness.** Entra changes apply at the next sign-in, bounded by the
session cap: 8 h; **4 h** for sessions holding `internal-admin` or
`internal-org-admin`; **1 h** for the master user. In-app changes are read
per request and apply on the next request.

## Sign-in methods

| Method | Where | Role |
|---|---|---|
| Entra ID (OIDC) | All environments; **required in `prod` once SSO is approved** — until then `prod` runs in *Pre-SSO mode* | From the token |
| **Master user** (username + password) | All environments; **required** in Pre-SSO `prod` | Always `internal-admin` |
| **Password users** (email + password, amended 2026-11-14) | All environments, while password sign-in is on (*Password users*) | In-app role grants, member team and admin scopes, set in Settings or on the user page (unit US2, 2026-11-24; Design System — *The user page*) |
| Dev login (no password) | **Outside production and only while Entra is not configured** | With no identity: chosen at sign-in, default `internal-admin`. With an identity: that stored user's `lastSeenRoles` (amended L3c2, user, 2026-11-16) |

**Master user** (break-glass and first-time setup; amends System
Architecture *Sign-in providers*):
- **Credential:** `AUTH_MASTER_USERNAME`; only an **Argon2id hash** of the
  password, as an SSM SecureString injected via the task definition's
  `secrets` — never in the repo, image or DynamoDB. Both go through
  `env.ts`; absent → the method is not offered.
- **Second factor:** ~~TOTP required in `prod` (secret also an SSM
  SecureString).~~ Superseded 2026-11-27 (D38): the master user signs in
  with its user name and password alone, in every environment, `prod`
  included; `AUTH_MASTER_TOTP_SECRET` is accepted and ignored.
  Constant-time verification, generic errors.
- **Lockout (R1, 2026-11-10):** stored on the master identity item
  (`failedAttempts`, `lockedUntil`, atomic `ADD`) so every task shares it;
  the counter restarts after a lock expires; success resets it. The
  reservation whose increment reaches the limit reports the lock
  (`lockedNow`), even when a concurrent refused attempt's repair wrote
  `lockedUntil` first; a reset in between reports no lock (fix/master-lock-race, 2026-11-24, agent decision; T20).
- **Lockout:** 5 failures → 15 minutes. The one recorded exception to "no
  rate limiting".
- **Session:** 1 hour. Every sign-in, failure and lockout is audited and
  alarms.
- **Identity:** fixed namespaced `oid` `master:` (never collides with
  Entra); cannot be demoted or deleted in the app; listed in the access
  review.
- **Custody:** sealed with two-person control, rotated after every use and
  at least yearly, test sign-in quarterly (`auth-setup.md` — *Master user*).
  In Pre-SSO mode it stays break-glass: it creates the first password
  `internal-admin`, is rotated and sealed again, and is not the daily admin
  login.

**Dev login.** Outside production and only while Entra is not configured, a
no-password login offers a role choice (R1) and, from L3c (user, 2026-11-16), an
optional identity: an email or a dashboard `oid`. **Amended L3c2 (user,
2026-11-16; a dev-debugging aid, not a production feature):** with the identity
empty, the session is the Local Developer (`local:dev@localhost`) with the role
chosen on the form (default `internal-admin`), as before. With an identity, it
must match a stored identity (by `oid`, or by lower-cased email), and the session
is that user's: its `oid`, email and name, and as role claim the stored
`lastSeenRoles` filtered to valid global roles (the claim that user had at their
last real sign-in); an absent or empty claim gets the baseline a password user
with no roles gets (`internal-viewer`, via `resolveGlobalRoles`). The form's role is
ignored entirely, and the sign-in page disables the Role select while an identity
is typed. In-app grants, team-lead scopes and affiliations then apply per request
as for that user. An identity that is not stored (unknown email or unknown `oid`)
is refused with the one generic failure; the synthetic `dev-` identity for an
unknown email is removed. A `master:` `oid` is refused (case-insensitive) before
any store read, and a dev sign-in as a stored identity never overwrites its stored
provenance (`authMethod`, `tid`, `lastSeenRoles`); only `lastSignInAt` moves.
**It is rejected by env
validation when Entra is configured** (amending *Sign-in providers*, which
allowed both outside production). Production fail-closed checks are
unchanged; no production bypass exists (Rule 70.11).

**Team lead sign-in (management improvements D14, agent decision,
2026-11-17; item 1, unit M3; was "dev sign-in as a lead", renamed at the user's direction, 2026-11-18).** A lead is a **scope**, not a global role, so
the role select (`GLOBAL_ROLES`) could not offer it. The form gains a
**Team lead** option that signs in through the stored-identity path above as
the seeded team lead identity (`local:team-lead@localhost`, email
`team-lead@localhost`, renamed at the user's direction, 2026-11-18),
which `pnpm db:seed` stores with a team-scope `internal-team-admin` item on
the first seeded team. The scope comes from the store per request, as for any
stored identity; the typed text and the option never supply a role or a
scope, the session token carries no scope, and no `Lead` app role is
created. When the seeded identity is missing, the option fails with the one
generic failure. The option exists only where the dev login exists (outside
production, Entra not configured; T7). Reason: no new auth path; the lead's
rights are tested as a real stored scope.

### Pre-SSO mode

Amended 2026-11-14 (user, D19): setting up SSO needs company approval and
governance, so `prod` may run **without Entra** until it is approved. Env
validation accepts `APP_ENV=prod` with the Entra variables unset only when
the master user is configured (~~with TOTP~~; no code since 2026-11-27, D38); everyone else signs in as a
password user. Turning SSO on later is configuration only: the two Entra
CDK inputs and the client-secret parameter, then a redeploy (Platform —
*Inputs*). From then on the rules in *Identity, SSO mapping and defaults*
apply and password users move to Entra through *SSO reference and binding*.

### Password users

Amended 2026-11-14 (user, D9 superseded by D20; storage D21). They replace
v1's dev-only stored local users.

- **Accounts.** Only an `internal-admin` creates, disables, re-enables,
  resets or deletes a password user (`/api/password-users`, audited). A person without a sign-in (*Approve without a sign-in*, unit AP1) is not a password user until an `internal-admin` sends a setup link. The
  admin enters the work email (lower-cased; it is also the person's
  canonical usage identity, *Canonical usage identity*), a display name and,
  optionally, the SSO reference below. The email must not be another
  identity's email, usage identity or alias (`409`). Global roles are in-app
  role grants (D15); the member team and admin scopes are ordinary UI-sourced
  items under the user's identity, managed as for Entra users (*Permission
  matrix*). The last enabled password `internal-admin` is protected (`409`)
  while Entra is not configured (atomic, *Enforcement* item 8).
  Credential-affecting writes need recent authentication (create, reset,
  delete; *Recent authentication*; the TOTP reset was removed 2026-11-27, D38).
- **Identity.** Each password user gets an identity `oid` `local:<uuid>`
  (random, namespaced; never collides with Entra or `master:`), `tid`
  `local`, and `authMethod: password`.
- **Setup (D22).** Creating or resetting a user returns a **one-time setup
  link** in exactly one response (`no-store`; never stored or shown again):
  `https://<host>/account/setup#<token>`, a 32-byte random token in the URL
  fragment so it never reaches access logs. Only its SHA-256 hash and expiry
  (72 h) are stored; it is single-use, and a reset or delete invalidates it.
  The setup page posts the token to the Auth.js **`password-setup`**
  credentials provider (no new unauthenticated Route Handler), which sets
  the password and starts a session (no code: D38, 2026-11-27). An unknown,
  used or expired token gives one generic error.

  **Identity at creation (unit UP2, 2026-11-27; agent decision D-R4-7).**
  Creating a password user also writes the person's identity record: the
  `local:` id the user already gets, the email, the display name, the sign-in
  method, and no last sign-in. Reason (the user's report, 2026-11-27: the
  added person "does not appear in People table or teams view"): the people
  list reads identity records, and until now one was written only at the
  first sign-in. The record grants nothing: no role, no team, no scope.
  *UP2 agent decisions (2026-11-30; coordinator rulings the same day):*
  `lastSignInAt` is optional on the identity record: absent until the first
  sign-in, never `null` or an invented date. People shows "—", the user page
  "Never signed in", the access-review CSV an empty cell, and a sort puts
  it last. A person who has never signed in is **not stale and not
  inactive** in the access review and the stale-pending list [as "no
  record means never seen": staleness measures time since a sign-in, and
  the creation date is not one]. Roles, teams and scopes still come only
  from grants and affiliations (`lib/data/access/authorization.ts`,
  `lib/auth/policy.ts`), never from the identity record.
  *UP2 review decisions (2026-12-01, coordinator rulings):* **(a)** When a
  password user is later bound to SSO, the bind deletes the `local:`
  identity record in the same transaction that moves the person's other
  items to the Entra id [the Entra identity supersedes it; leaving it would
  show the person twice in People and give the LiteLLM sync two identities
  on one email key, so it would skip the person as ambiguous]. **(b)**
  Deleting a password user also removes the claims its LiteLLM link holds:
  the `LITELLMUSER#` claim and the `USAGEKEY#` claims of the link's usage
  identities and aliases, each deleted only while it is still owned by
  this person (a conditional delete on its owner), inside the one
  transaction, at most 100 items, with a clear error above that [a claim
  another identity has taken since must never be removed].

  - The Add user dialog's team step then adds a **member by id** (the
    existing add-member route with `oid`), not an email invite. In SSO mode
    nothing changes: the step is an invite, bound at the first SSO sign-in.
  - Creation runs the LiteLLM link step that a first password sign-in runs
    (the placeholder `PENDING#{email}`, the same refusals, no LiteLLM call).
    Reason: the email key of a password user is the email an `internal-admin`
    typed, at creation and at sign-in alike (SM3), so this is not weaker than
    linking at the first sign-in. **SM6 is amended:** in password mode the
    link is made when the user is added, or by the next sync run. The Joiner
    rule (an invite binds only at an SSO sign-in, SM8) is unchanged.
  - Deleting a password user removes what creation wrote: the identity, the
    membership and the LiteLLM link (the claim is released).
  - A password user created before this unit appears in the people list at
    their first sign-in, as before; nothing is backfilled. *Except at an approve (unit AP2, D-AP2-2).*

  | Test | Proves |
  |---|---|
  | T-UP10 | Creating a password user writes the identity record with the `local:` id; the directory lists the person at once; nothing is granted; deleting the user removes the identity, the membership and the link |
  | T-UP11 | The team step adds a member by id for a password user and an invite in SSO mode; creation makes the LiteLLM link from `PENDING#{email}` under the sign-in rule's refusals, with no LiteLLM call |

- **Passwords.** Argon2id hash only (the master user's parameters), never
  returned by any API or logged. 12–128 characters, no composition rules,
  rejected when in a bundled common-password list; **no periodic rotation**
  (NIST SP 800-63B). A signed-in password user may change their own
  password with the current one on the **Account
  page** `/dashboard/account` (D30): current password, new password and
  confirmation (no code since 2026-11-27, D38), posted to `POST
  /api/account/password`; other sign-in methods see their method and no
  form. A forgotten password is an admin reset (no self-service reset:
  there is no email service).
- **Credential version (D29).** The `LOCALUSER` item carries an integer
  `credentialVersion` (absent = `0`), copied into the JWT at sign-in
  (`password` and `password-setup`). For every request of a password session
  the session check reads the item (uncached, Rule 60.10) and ends the
  session (`401`; pages redirect to sign-in) when the item is missing, not
  `enabled`, or its `credentialVersion` is higher than the token's. An own
  password change, an admin reset, a disable and a
  delete increment it in the same transaction as the change, so every other
  session of that user ends on its next request (the admin TOTP reset was
  removed 2026-11-27, D38). The session that changed its own
  password keeps going without the client's help: the change stores a
  marker `selfChangeSignedInAt` equal to that session's `signedInAt`, and the
  session check adopts the stored version only when the marker matches the
  token's own `signedInAt`, compared to the **millisecond** (user,
  2026-11-15), so a session that signed in within the same second as the
  changer is still ended. No `update` payload is ever read. Any other
  increment clears the marker. Residual risk: *Residual risks* — the
  stolen-copy limit.
- **TOTP (D23).** **Superseded 2026-11-27 (D38).** A password user signs
  in, sets up and confirms with a password alone, whatever the role. A
  stored secret (`totpCipher` and the last used step) is ignored and deleted
  at the user's next successful sign-in or password change; no secret is
  created or read. The text that follows is the old rule, kept for history:
  ~~**Required** when the user holds any global role other
  than `internal-viewer` or any admin scope; optional otherwise. A grant
  that makes it required takes effect at the next sign-in, which requires
  enrolment before a session is issued. A user who needs TOTP but never
  enrolled gets no session from the password sign-in; the enrolment path is an
  admin-issued **reset** link, whose setup flow enrols TOTP when required
  (D31; no separate enrolment route). The secret is envelope-encrypted
  with a CMK data key before it is stored and never returned; the last used
  time step is stored and a reused code is refused.~~
- **Sign-in.** The sign-in page carries the email and password form (Design System — *Sign-in page*, unit SI1, 2026-11-25; user, Q-R3-3, 2026-11-25: yes, the labelled form, shown only where password sign-in is on). It posts to the `password` provider through a server action; a refusal returns one generic state and no detail. Email + password (no code since 2026-11-27, D38) through the Auth.js `password`
  credentials provider. Per-user lockout as for the master user (5 failures
  → 15 minutes, atomic `ADD`, shared by every task); an unknown email runs
  the same Argon2id work against a dummy hash and returns the same generic
  error. Session caps as for Entra users (8 h; 4 h with `internal-admin` or
  `internal-org-admin`). Disabled, deleted, locked and `sso-bound` users get
  the same generic error.
- **Alongside Entra (D24).** A `GOVERNANCE`/`PASSWORD_SIGNIN` switch
  (`internal-admin`, audited, versioned) turns password sign-in off for
  everyone. It is on by default, so that, once Entra is configured, users
  not yet bound keep working while they move; the access review flags every
  enabled password user, and turning the switch off once everyone is bound
  is a runbook step. It cannot be turned off while Entra is not configured.

### Authenticator codes removed (unit AU1, 2026-11-27)

D38 (the user's decision). The master user signs in with its user name and
password; a password user with a password, whatever the role. Setup, the
reset link, the step-up and the own password change ask for a password
only; the TOTP reset (button and `POST
/api/password-users/[email]/totp-reset`) is removed, while its audit action
stays in the shared list so old records still parse. A stored `totpCipher`
and its last used step are never read and are deleted at the user's next
successful sign-in or password change. `AUTH_MASTER_TOTP_SECRET` and
`TOTP_KMS_KEY_ID` stay optional, accepted and unused; `prod` without Entra
still requires the master user (user name and hash) and fails validation
without it. The lockouts, the rate limit, the generic failure message, the
password rules, the single-use setup link, the master user's 1-hour session,
and its audit record and alarm are unchanged.

Agent decisions (unit AU1, 2026-12-01): the Password users list keeps the
`totpEnrolled` field of the shared response schema (shared schemas are
append-only in round 4), but no page shows it; removing it is a later
schema change. The KMS envelope code (`lib/data/secret-envelope.ts`,
`lib/auth/secret-envelope.ts`) and `@aws-sdk/client-kms` are removed,
because deleting a stored secret needs no decrypt and nothing else uses
them. The bind's removal of `totpCipher` and `totpLastStep`
(`lib/data/access/sso-binding.ts`) stays: it deletes a stale field.

| Test | Proves |
|---|---|
| T-AU1 | Sign-in with a password alone succeeds for a password user of any role; a stored secret is ignored and removed; the lockout and the rate limit still hold; the generic failure message is unchanged |
| T-AU2 | Setup needs no code; `TOTP_REQUIRED` and `TOTP_INVALID` are gone; the reset link sets a password only |
| T-AU3 | The step-up accepts the password alone, for a password user and for the master user; the TOTP reset route is gone (`404`) and out of the registry |
| T-AU4 | The master user signs in with user name and password alone, in `prod` too; its lockout, its 1-hour session and the audit record of every attempt are unchanged; `prod` without Entra and without the master user still fails validation; a set `AUTH_MASTER_TOTP_SECRET` or `TOTP_KMS_KEY_ID` is accepted and ignored, and neither is required |
| T-AU5 | No authenticator field or column in the setup page, the sign-in form, the step-up dialog, the password change form and Settings → Password users |

### SSO reference and binding

Each password user's record carries the person's **future Entra identity**,
so enabling SSO converts accounts in place (user, 2026-11-14).

- **Stored:** `sso.expectedUpn` (defaults to the email), optional
  `sso.expectedOid` (the person's Entra object id, copied from Entra by the
  admin — the stronger match), and, once bound, `sso.tid`, `sso.oid` and
  `sso.boundAt`. Each expected value is reserved by an `SsoReservation` item
  and each binding by an `SsoRef` item (*Data model additions*), written in
  the same transaction with `attribute_not_exists(PK)`, so one Entra
  identity can never attach to two people.
- **Bind (D25)** at an Entra sign-in when `tid` is the configured tenant and
  either the token's `oid` equals a reserved `expectedOid`, or, with no
  `expectedOid` set, `preferred_username` equals a reserved `expectedUpn`
  case-insensitively. The `email` claim and guest UPNs (`#EXT#`) never
  match (T2). **One `TransactWriteItems`** moves every item that references
  the `local:` identity (member affiliation, admin scopes, role grants,
  identity link, usage-key claims) to the Entra `oid`, writes the `SsoRef`,
  deletes the reservations, sets the password user's `status: sso-bound`
  and writes one `identity.bind.sso` audit record (actor `system`, with both
  ids). A person whose items would not fit one transaction, or whose Entra
  `oid` already owns items, is **not** merged: the Entra sign-in proceeds as
  a separate identity and Settings flags the conflict for an
  `internal-admin` to resolve.
- **After binding** the password is refused for that user and Entra is
  their only sign-in; their dashboards, budget and spend continue under the
  same email. Roles then follow *Identity, SSO mapping and defaults*: the
  token's app roles plus the migrated in-app grants, with SSO precedence for
  team items.

## Visibility and inheritance

Per team, plus per department. Editable by `internal-admin`,
`internal-org-admin`, and an `internal-team-admin` whose scope covers it.
Least-privilege defaults; a missing item means the defaults.

| Setting | Values | Default |
|---|---|---|
| Team level — members see the team's totals and breakdowns (Team Detail; its rows on Teams, Services, Ranking) | `visible` / `hidden` | `visible` |
| User level — per-user rows for this team | `all` / `own` / `none` | `own` |
| Department level — the department's totals (Departments card, Department Detail, department rows in Overview and Ranking) for members of its teams | `visible` / `hidden` | `hidden` (it reveals sibling teams' aggregate spend) |
| Department cap — `maxUserLevel` for its teams | `all` / `own` / `none` | `own` |

**Inheritance — child narrows parent** (LiteLLM: key and team must both
allow): `effective = min(organisation cap, department cap, team setting)`,
with `hidden < visible` and `none < own < all`.
- **Organisation cap** = the per-user approval gate (`APP_ENV=prod`):
  until an `internal-admin` records the works-council / data-protection
  approval (who, when, reference; audited), **every** caller —
  `internal-admin`, `internal-org-admin`, `internal-auditor` and
  admin-scope holders alike — sees per-user **counts** only, and user level
  is capped at `own`. Everyone always sees their own usage. The access
  review and the audit log are not per-user cost and stay available.
- A team setting above its department cap is stored, **applied as the cap**,
  and shown as "limited by department".
- Callers below `internal-org-admin` see organisation-wide views (Overview
  KPIs, rankings) only over in-scope data, labelled "your teams". (Under
  review 2026-11-16: the Usage pages are now shown only to organisation-level
  roles; whether a lead keeps any scoped cost view is open — *Navigation and
  landing by role*. The rule stays in force for every scoped read.)
- **Privacy:** per-user cost is personal data; the legal basis and retention
  are a **(user)** decision (DPO/HR) — proposed wording under *Decisions*.

**Evaluation order** — the single `resolveScope` pipeline; any failure
denies (`401`/`403`/`404` per *Enforcement*): (1) token valid (issuer,
`tid`, `oid`, session cap) → (2) global role → (3) member affiliation and
admin scopes (precedence above) → (4) inherited caps → (5)
`can(action, resource)`.

### Navigation and landing by role

*Added 2026-11-16 (user, mock-up review). Pages and routes: Design System —
*Navigation (Sidebar)*, *Management pages*, *Settings Page*.* Role words:
**admin** = `internal-admin`, **org admin** = `internal-org-admin`,
**lead** = `internal-team-admin` (any scope), **user** = `internal-viewer`
and members, **auditor** = `internal-auditor`.

| Sidebar item | admin | org admin | auditor | lead | user |
|---|---|---|---|---|---|
| **Usage** — Overview, Ranking, Cost by department, Cost by team, Cost by service, Cost by user | ✓ | ✓ | ✓ read-only | ✗ (no AWS cost view, decided 2026-11-17) | ✗ |
| Usage — My usage (moved from Management 2026-11-17, user; second in the group, D1) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Usage — Team usage (D7, user, 2026-11-17; global readers: coordinator decision, 2026-11-17, MI-D7; *shown from the M2 merge, 2026-11-18 (`TEAM_USAGE_ROUTE = true`, Design System — D7)*) | ✓ every team | ✓ every team | ✓ every team, read-only | ✓ teams in scope (a live admin scope) | ✗ |
| **Management** — Team | ✓ every team | ✓ every team | ✓ read-only | ✓ teams it leads | ✗ |
| Management — Users | ✓ | ✓ | ✓ read-only | ✗ | ✗ |
| Management — LiteLLM: tabs Organisation, LiteLLM teams, LiteLLM users (D2, agent decision, 2026-11-17; replaces the Organisation item) | ✓ | ✓ | ✓ read-only | ✗ | ✗ |
| Management — Audit | ✓ | ✗ (see below) | ✓ | ✗ | ✗ |
| **Administration** — Settings | ✓ | ✓ (no configuration except the LiteLLM toggles, LD24; team links moved to Management → LiteLLM, D3) | ✓ read-only tabs only | ✗ | ✗ |

- **Decided 2026-11-16 (user):** the Usage group is organisation-level and
  shown to admin and org admin; My usage to every signed-in role (in
  Management then; **moved to the Usage group 2026-11-17, user**, see
  B1-14); Team to lead, org admin and admin; Organisation, Users and Audit to
  org admin and admin; Administration to admin and org admin, last in the
  side panel. **Landing page:** admin and org admin → Cost overview
  (`/dashboard`); lead and user → My usage (`/dashboard/me`). This replaces
  the 4R.5 *My teams* landing for a lead.
- **Auditor** (agent decision, 2026-11-16: the review's table names the
  managing roles only; `internal-auditor` still "reads everything,
  read-only" per *Roles*, so it keeps every read view): Usage, the
  Management read views and Audit, read-only; landing → Cost overview; in
  Administration only the tabs it may read (Settings → LiteLLM read-only).
- **Audit for org admin** (agent decision, 2026-11-16: the review keeps both
  audit sources' permissions as they are — Design System — *Management
  pages*; today neither the app audit log nor the LiteLLM audit is readable
  by `internal-org-admin`): the Audit item renders only for a caller who may
  read at least one source, so an org admin does not see it. Giving org
  admins audit read is a permission change and stays the user's (*Decision
  policy*).
- **Hidden means absent and `404`.** An item the caller may not see is not
  rendered (never disabled), and its route — and any redirect that lands on
  it — returns the same `404` body as a missing page (*Enforcement* item 2;
  Rule 10.3). Visibility is enforced by the policy module on the server for
  every page and Route Handler; the navigation filter only mirrors it.
- **Lead team-scoped actions** keep their permissions (*Permission matrix*,
  unchanged) and move to Management → Team for a lead, who does not see
  Administration (Design System — *Management pages*).
- **Visibility settings** (*Visibility and inheritance*, above) keep
  governing every scoped read route and the Team Detail, Services and
  Ranking data; with the organisation-level Usage items hidden for users, the team-level and
  user-level settings currently have no page that shows them to a user.
  They stay in force and editable; a page that surfaces them to users is a
  later decision.
- **Lead AWS cost view — decided 2026-11-17 (coordinator, under the user's
  delegation; asked 2026-11-16).** A lead has **no** "AWS-billed cost" tile
  and no Bedrock/AWS cost view of its teams: least privilege, and AWS
  billing is account-level, not team-level. The tile (Design System —
  *Management pages*, addition 2) is not built. The lead-scoped read rules
  and Route Handlers from 4R.3 stay in force (the API still filters by
  scope); only the pages are closed.
- **Slice B1 decisions (agent decisions, 2026-11-17; implementation-phases
  — *Phase 5*, Slice B1).**
  - **B1-1** The Usage group is decided on the stored scope's global-reader
    flag (`Scope.global`: admin, org admin, auditor), not the role claim.
    Reason: the scope is what the pages filter on (D-R5-2a).
  - **B1-2** Every Usage route — `/dashboard/ranking`, `/dashboard/departments`
    and `/dashboard/departments/[id]`, `/dashboard/teams` and
    `/dashboard/teams/[id]`, `/dashboard/services`, `/dashboard/users` —
    returns the missing-page `404` to a caller who is not a global reader.
    Reason: the detail routes are drill-downs of hidden items; a hidden
    item's route is never reachable.
  - **B1-3** `/dashboard` and `/dashboard/home` redirect such a caller to
    `/dashboard/me` rather than `404`. Reason: `/dashboard` is the sign-in
    callback target; the Overview content is never rendered for them.
    `?view=overview` has no effect any more (D-R5-1 superseded in code).
  - **B1-4** Landing: global reader → `/dashboard`; everyone else, a lead of
    any scope included → `/dashboard/me` (D-R5-2 superseded in code).
  - **B1-7 Settings stays visible until B2 (coordinator ruling,
    2026-11-17).** The navigation mirrors the server, and the Settings
    route still serves a lead and a user (unit D's interim tabs). B1 keeps
    the Settings item for every signed-in caller; B2 builds the route gate
    (`404` for lead and user) and hides the item in the same change. Until
    then the Administration row above is not yet applied for lead and user.
  - **Management in B1:** the existing LiteLLM item is shown to every
    signed-in caller; B2 replaces it with Team, Organisation, Users and
    Audit per the matrix.
  - **B1-14 My usage is a Usage item (user, 2026-11-17, screenshot
    review).** My usage sits last in the Usage group and is shown to every
    signed-in caller. The Usage group therefore renders for everyone: a
    global reader sees all seven items, a lead or a user sees only My
    usage. B1-1 and B1-2 still hold for the six organisation-level items
    and their routes; `/dashboard/me` is never gated. Position (agent
    decision): last, so Overview stays first for a global reader, whose
    landing it is. *Position superseded 2026-11-17 (user, management
    improvements MI-D1): My usage is second, after Overview, and Team
    usage third. "A lead or a user sees only My usage" superseded
    2026-11-17 (user, MI-D7: "Team lead is also a user"): a lead with a
    live admin scope sees My usage and Team usage (Team usage was hidden until M2 landed its page; shown from 2026-11-18, `TEAM_USAGE_ROUTE = true`, Design System — D7); a user sees only My
    usage; a global reader sees all eight items (Team usage included,
    MI-D7). The rest of B1-14 holds.*
- **Slice B2 decisions (agent decisions, 2026-11-17; implementation-phases
  — *Phase 5*, Slice B2).**
  - **B2-1 One server capability function.** `managementAccessFor(session)`
    (`lib/manage-access.ts`, server-only, never cached) decides every
    Management and Settings item from the stored roles and the live scope:
    Team for a global reader or a live lead (team or department scope);
    Organisation and Users for a global reader; Audit for a caller who may
    read the app audit log (the Access capability `auditLog`) or the
    LiteLLM audit (admin, auditor); Settings for a global reader. Each page
    calls it and returns the missing-page `404` when its flag is false; the
    navigation renders the same flags. A read error fails closed (every
    flag false). Reason: one decision for page and nav, as B1-8.
    *Amended 2026-11-17 (MI-D2, MI-D7): the `organisation` flag becomes
    `litellm` (the LiteLLM area, same rule) and `teamUsage` is added.*
  - **B2-2** Settings is hidden for a lead and a user and every Settings
    route returns `404` to them (the B1-7 deferral, now applied). The
    lead's team-scoped access actions (members, team admins, pending
    access, visibility) are mounted on Management → Team, through the same
    Access sections and routes.
  - **B2-3 Redirects.** `/dashboard/litellm` follows `?tab=` (`team`,
    `organisation`, `users`, `audit` → the matching `/dashboard/manage/`
    route; anything else → `/dashboard/me`); `/dashboard/litellm/team-config`
    → `/dashboard/manage/team`, keeping `?team=` (*from 2026-11-23, unit TM1: `/dashboard/manage/team?team=<id>` in turn redirects to `/dashboard/manage/team/<id>`, so the team-config URL lands there in two steps*); `/dashboard/settings/audit`
    → `/dashboard/manage/audit`. A temporary redirect (reversible); a
    target the caller may not see returns `404` there. *Amended 2026-11-17
    (MI-D3): `?tab=organisation` now lands on
    `/dashboard/manage/litellm/organisation`, and
    `/dashboard/manage/organisation` redirects there.*
  - **LiteLLM item removed** from Management once its views have routes.

- **Management improvements decisions (2026-11-17; units M1–M3; Design
  System — *Management improvements*).** User decisions are marked; the
  others are agent decisions (Rule 00.3).
  - **MI-D1 Order (user, Q1).** Usage: Overview, My usage, Team usage,
    Ranking, Cost by department, Cost by team, Cost by service, Cost by
    user. Management: Users, Team, LiteLLM, Audit. Supersedes B1-14's
    position ("last"); who sees each existing item is unchanged. A lead's
    Usage group is My usage, Team usage; its landing stays My usage (B1-4).
  - **MI-D2 LiteLLM area (agent decision, 2026-11-17, items 2 and 10).**
    `/dashboard/manage/litellm/{organisation,teams,users}`, for admin,
    org-admin and auditor (read-only); absent and `404` for a lead and a
    user. The capability is the `litellm` flag of `managementAccessFor`,
    which replaces its `organisation` flag (same rule: a global reader).
    Reason: it follows the user's Management order (MI-D1: LiteLLM holds
    Organisation); the callers are those who see Organisation today.
  - **MI-D3 Settings → LiteLLM keeps configuration only (agent
    decision, 2026-11-17).** Team links and
    Users move to MI-D2; the old URLs redirect on the server (Design System
    — *Routes and redirects*). Reason: management views belong under
    Management, configuration under Administration (the 2026-11-16 split).
  - **MI-D4 No permission change with the move (agent decision,
    2026-11-17).** Team-link writes stay
    `internal-admin` and `internal-org-admin` (LD24), which is what item 4
    asks for; LiteLLM team creation stays `internal-admin`. Reason: the move
    changes where a control is, never who may use it.
  - **MI-D7 Team usage and the `teamUsage` flag (user, Q3: "Team lead is
    also a user").** `managementAccessFor` gains `teamUsage: boolean`, true
    when the caller is a global reader (admin, org-admin, auditor) or holds
    at least one live admin scope (team or department; a suspended SSO
    scope does not count); a read failure closes it with every other flag.
    The sidebar item and `/dashboard/team-usage` both follow it. The page's
    team list is every team for a global reader, and otherwise only the
    teams of the caller's scopes (a department scope covers its teams,
    created teams included by their stored department); a team outside it,
    or a caller without the flag, gets the missing-page `404`.
    - **Global readers (coordinator decision, 2026-11-17, under the user's
      delegation; supersedes the agent decision of the same day that gave
      them the item only through a scope they hold).** Admin, org-admin
      and auditor may open Team usage for **any** team, since they already
      read every team (`GET /api/litellm/teams/[teamId]`). The Organisation
      tab's `open-team` row links to Team usage (`?team=<id>`), and Cost by
      team's LiteLLM panel offers "Sum of members" on request, both through
      the same `GET /api/litellm/teams/[teamId]?include=memberSum` (App
      Teams spec — AT6). Reason: one reader per figure, so no new route —
      the member sum has one route, and the place it moved to from the Team
      page must be reachable by the callers who read it there.
    - **The sidebar item for a global reader (coordinator decision,
      2026-11-17, under the user's delegation): shown.** A global reader
      without a scope sees the Team usage item too. Reason: the page and
      the nav follow one flag (B2-1); an item whose route the caller may
      open is never hidden, and a hidden item's route is always `404`
      (Design System — *Navigation (Sidebar)*).
    - M1 adds the flag and the item; M2 builds the page and reads the flag.

## Membership, admin scopes and lifecycle

Access comes from **explicit affiliation and scopes**, never from usage data
(`byUser`): usage-derived access would exclude people who never call Bedrock
and admit anyone who once used an account.

- **Member: at most one team.** Its department is implied per day by the
  rollups (*Historical Snapshots for Department/Team Names*). One item per
  user enforces "single team".
- **Admin scopes: one or more** teams and/or departments, each its own item.
  An admin scope implies read access to its team or department; the holder's
  own member team is independent. Oversight of several teams is several team
  scopes or one department scope (which covers teams added later).
- **Department scope is per day** (decision W3): a team that moved
  department counts for a department-scope holder only on the days its
  rollups name that department.
- `internal-admin`, `internal-org-admin` and `internal-auditor` need neither.

**Joiner.** An admin enters a work email or UPN → a **pending** member
affiliation (or pending admin scope). At first sign-in it is **bound to the
`oid`** when `tid` is the configured tenant and the lower-cased
`preferred_username` (UPN) equals the pending key (audited, actor `system`).
**Amended R2 (2026-11-12):** the `email` claim is display-only and is never a
bind key (it is not a verified, unique attribute in Entra); a guest UPN
(`#EXT#`) is never bound automatically; there is no fallback to `email`. Two
pending affiliations for different teams bind neither (fail closed). After binding,
`oid` is the key, so a UPN change or reuse cannot redirect it. An SSO member
mapping at the same sign-in wins and the invite is discarded (audited). No
Graph permission or client secret is needed. Pending items grant nothing.
An invite that does not bind at sign-in can be accepted by a manager
(*Accept a pending invite*, below).

**Accept a pending invite (unit INV1; user, 2026-11-18: "Admin and team
lead should be able to accept a 'sent by them' invitation to the team").**
For an invite that did not bind at sign-in — a UPN that differs from the
key, a guest (`#EXT#`), or two pending invites for different teams — a
manager binds the pending **member** invitation to an identity that has
already signed in, so the person becomes a member now (user decision,
2026-11-18). Pending admin scopes are not accepted this way (agent
decision, 2026-11-18: the request was about team membership; an admin
scope stays a grant). Rules:
- **Who (user, 2026-11-18):** the person who sent the invite, any lead
  whose scope covers the team, `internal-org-admin` and `internal-admin` —
  the roles of the add-member row. The sender may accept only while they
  still hold that permission on the team (agent decision, 2026-11-18:
  "sent by them" never outlives the scope it was sent under, BR4
  precedent): the sender is a subset of those roles, never an extra role.
- **Target:** an existing identity (signed in at least once; from 2026-12-01, unit AP1, a candidate may also be a `local:` identity whose sign-in email equals the key, and the request may ask for a person without a sign-in, *Approve without a sign-in*) in the
  configured tenant, chosen from a server-computed candidate list, never
  typed. Candidates are identities with no member team whose UPN equals
  the pending key, whose guest UPN encodes it (`jane_example.com#EXT#@…`
  for `jane@example.com`), or whose stored email equals it (agent decision,
  2026-11-18: a lead gets no free search over people, D37; the email is a
  candidate signal only, shown for a human decision, never a bind key).
  `internal-admin` and `internal-org-admin`, who already read the identity
  directory, may also pick from it (superseded 2026-11-27 by *Approve, a
  confirmation*, unit TM2: the target is always a server-computed
  candidate, the user asked for no search). The dialog shows the key against the
  identity's UPN and email before confirming, with the mismatch marked.
- **Refusals:** the invitee accepting their own invite (target `oid` = caller)
  `403 FORBIDDEN`; a target holding any global role (claims ∪ stored grants)
  `409 PRIVILEGED_TARGET`; a target in another tenant, or not found, `404`;
  a target with an SSO-sourced affiliation `409 MANAGED_BY_SSO`; a target
  already in a team `409 ALREADY_AFFILIATED`; a stale `version` `409
  CONFLICT`; an invite no longer pending `409 CONFLICT` only when the
  target already holds this team (a replay), otherwise the missing-key
  `404` (*Details*; amended 2026-11-18, INV1 review Q-B1); a team outside
  the caller's scope, a key not pending for that team, the same `404` body
  as a missing one.
- **Write:** one `TransactWriteItems` — delete the pending item (conditional
  on its `version`), write the affiliation keyed by `oid` (UI-sourced,
  conditional on no affiliation), and write the `affiliation.invite.accept`
  audit record (actor, pending key, team, target `oid`, reason, result). A
  required reason of 1–280 characters (superseded 2026-11-27 by *Approve, a
  confirmation*, unit TM2: the reason is optional, 0–280, stored when sent;
  the user's decision). Authorization data: never cached
  (Rule 60.10).
- **Details (agent decisions, 2026-11-18, INV1 red stage):** a replay finds
  the pending item gone, so the route answers `409 CONFLICT` when the target
  already holds the affiliation on this team, else the missing-key `404`
  (T-INV4 with T-INV5); "a global role" for the privileged refusal is
  `internal-admin`, `internal-org-admin` or `internal-auditor` by claim or
  stored grant (`internal-viewer` is everyone's default); the self-accept
  `403` comes before the privileged `409`; an admin-scope pending key is the
  missing-key `404`; `?q=` from a lead is ignored; for `internal-admin` and
  `internal-org-admin` `?q=` returns directory matches of `q` (in the
  tenant, unaffiliated) instead of the key candidates (superseded
  2026-11-27 by *Approve, a confirmation*, unit TM2: the candidates route
  takes no `q`); the key in the path
  matches case-insensitively, and a malformed key is `400`. The candidate
  read writes no audit record. Every refused accept writes one `denied`
  record (*Audit log*, D17), the self-accept `403` and the
  `PRIVILEGED_TARGET` `409` included, as on M3's link and create routes
  (orchestrator ruling, 2026-11-18, INV1 green stage). A lead naming an
  `oid` outside the candidate set is an authorization refusal (D17, T22
  probing): one `denied` record (`NOT_FOUND`) and the same `404` body
  (coordinator ruling, 2026-11-18, INV1 review Q-W1). With no Entra tenant
  configured the candidate and directory reads return no rows and no
  accept can name a target (fail closed; agent decision, 2026-11-18). Check
  order: the permission `403` and the out-of-scope team `404` (before
  parsing) → body and key `400` → self-accept `403` → the pending member
  key `404` (or the replay `409`) → the target: for a lead (not
  `internal-admin` or `internal-org-admin`) the candidate-set check runs
  first, so an unknown, a foreign-tenant and a same-tenant non-candidate
  `oid` share one path — the same `404` body and one `denied` record
  (`NOT_FOUND`), no existence oracle (amended 2026-11-18, INV1 review
  R2-B1; D17, T22); for `internal-admin` and `internal-org-admin` the
  target must be an identity in the tenant (`404`) → privileged `409` →
  the bind (`409` conflicts). *(Check order superseded 2026-11-30 by D-TM2d,
  unit TM2: one shared bindable predicate runs first for every role, then
  privileged `409`, then a Lead's affiliated target `404`, then the bind —
  see* Invites in the member list *→ D-TM2d.)*

**Approve, a confirmation (unit TM2, 2026-11-27; user: "rename to approve
and we dont need a search people to approve - only a confirmation and
done").**

- The action is named **Approve** everywhere it shows (superseded
  2026-11-27: "Approve and add").
- **The target is always one of the server-computed candidates, for every
  role.** Superseded 2026-11-27: "admins may also pick from the directory";
  the candidates route no longer takes `q`. Reason: the user asked for a
  confirmation with no search; it also narrows what an admin can bind. A
  person whose sign-in differs from the invited email is placed from
  Users → the person → Add to team.
- **The written reason is no longer asked.** `reason` is optional in the
  accept body (0–280 characters) and is stored in the audit record only
  when sent (superseded 2026-11-27: "required reason 1–280"; the user's
  decision). The record still carries the actor, the target, the team and
  the invited email.
- The dialog: one candidate → "Approve <name> (<email>)? They join <team>
  now."; no candidate → "This person has not signed in yet. They join at
  their first SSO sign-in." and no Approve button (superseded 2026-12-01 by
  *Approve without a sign-in*, unit AP1: the dialog confirms and Approve
  adds the person now); several → a choice among
  the candidates. Refusals and their order are unchanged.

| Test | Proves |
|---|---|
| T-TM2 | The target must be one of the server's candidates for every role (`404` otherwise); the candidates route takes no `q`; `reason` is optional and stored when sent; self-accept `403`, privileged `409` and the refusal order are unchanged; one `denied` record per refusal |
| T-TM3 | The dialog: one candidate confirms, none explains (the *none* case: superseded 2026-12-01, T-AP10), several offers the choice; no search box, no reason field; the label "Approve" on the Team page, the Users page and the LiteLLM members panel |

**Placing a person by hand (unit INV2; user, 2026-11-18: "with option to
invite", and "also a button to approve the invitation and add user to team
with/without user accepting the invitation").** Three actions, for the
callers of the add-member row (a lead in scope, `internal-org-admin`,
`internal-admin`), on the Team page Members panel and in Settings → Access;
on Management → Users and the user page for `internal-org-admin` and
`internal-admin`, the roles that reach those pages (a lead does not):

- **Invite** — the person has not signed in: `POST
  /api/teams/[id]/members` with `{ emailOrUpn }`, a pending member bound at
  first sign-in under the Joiner rule. No email is sent (Q4).
- **Add to team** — the person has signed in and has no team: the same
  route with `{ oid }`, member now.
- **Approve and add** — an invite exists and the person has signed in: the
  accept route above, with the same callers, refusals and required reason
  (agent decision, 2026-11-18: one write path to secure). It replaces the
  label **Accept invite**. (Superseded 2026-11-27 by *Approve, a
  confirmation*, unit TM2: the label is **Approve** and the reason is
  optional.)

The accept dialog preselects the target only when exactly one candidate is
exact: its UPN equals the invite key, or it is the identity linked to the
LiteLLM user that has this email. The link is a new candidate signal, never
a bind key; the server recomputes the target on accept with the check order
above, unchanged: for a lead the `oid` must be one of the server's
candidates, and for `internal-admin` and `internal-org-admin` an
unaffiliated identity in the tenant; a preselection never widens either set
(agent decision, 2026-11-24, INV2, confirmed by the coordinator: the plan's
T-IV1 wording collapsed INV1's two role paths into one, and the landed,
reviewed behaviour wins; the accept route is not changed). A person who has never signed in cannot
be a member yet, because a membership is stored under the identity; their
invite needs no step from them (user, 2026-11-18, Q5: they join at first
sign-in) (superseded 2026-12-01 by *Approve without a sign-in*, unit AP1, at
the user's direction: Approve gives the person a record without a sign-in
and makes them a member now). There is no new write route, permission or audit action.

For callers who may write members, a person's row carries a state:
`signed-in`, `invited` or `unknown`. Readers get no state. On the Team page
the state is per that team: `signed-in` is a member, or a signed-in
identity **matched to the row by the *Same person* keys** (the one function,
`matchLiteLLMUser`: the Entra id, then the tenant-checked UPN email key;
never a guest UPN or the `email` claim alone; ambiguous or disagreeing keys
are no match); `invited` is a pending member invite for the row's email on
this team; anything else is `unknown`. **Add to team** needs such a matched,
signed-in person **with no team**: only then does the row carry
`identityOid` (with the identity's name and email, which the confirm names),
and otherwise it offers no Add to team; `oid` keeps meaning a matched member
(amended 2026-11-25, INV2 review B1, coordinator: an email-claim match broke
the same-person rule and T2). The stored LiteLLM link names the identity
first; otherwise the match uses the LiteLLM user's real SSO id, so an email
key that names one identity while the SSO id names another is no match; when
the SSO id cannot be read, an email-only match gives no `identityOid` (agent
decision, 2026-11-25, INV2 round 1b: fail closed, as the sync does). A stored
link whose owner is not among the signed-in people (not signed in, gone, or
cut by the bounded read) is no match: it never falls through to the key
match (INV2 review R2-W1). The SSO-id read is `searchUsers` with
`withIdentity: true` for the team's users: GET only, once per request and
only for a member writer with a non-member row, at most 40 pages of 25; the
`sso_user_id` is compared on the server and never returned or logged (S20);
a failed or refused read fails closed and records a span event with the
error name or code only (Rule 60.17; agent decision, 2026-11-25, INV2 review
R2-B1, R2-W2). When the bounded identity read is cut, the
response says `truncated` and the panel notes it (Rule 60.17). On
Management → Users and on the user page, a row is `signed-in`, or `invited`
when pending member invites exist for the person's email or UPN, and then
carries `invites: [{ teamId, key }, …]`, every such invite, one **Approve and
add** per team (superseded 2026-11-27 by *Approve, a confirmation*, unit
TM2: **Approve**) (agent decisions, 2026-11-24 and 2026-11-25, INV2: the actions
need a target that the reads did not carry; a person may be invited to
several teams, review W4). On the Users page the team picker lists only the teams the
caller may add members to; the add-member route still refuses another
team, with the same `404` as a missing team and one `denied` record
(*Audit log*, D17). This replaces RS1 D6's single **Add to
team** action, which always created an invite.

**Invites in the member list (unit TM2, 2026-11-27).**

The user, 2026-11-27: "'Pending invitations' section should be merge to
team 'member' and clearly see that the user is not a member yet and show
then 'approve' button"; and a report: "This person already belongs to a
team" for a person who was in no list.

- **One list.** A pending **member** invite is a row of the team's member
  list, marked "Invited — not a member yet", with **Approve** and **Cancel
  invite** for a caller who may accept or remove it. A pending **admin**
  invite is a row of the team admins list, marked "Invited — not an admin
  yet", with Cancel only (INV1 accepts member invites only) (superseded 2026-12-01 by *Team leads from the member list*, unit TL1, D-TL-5: no new lead invitations from Team edit; existing pending ones stay listed with Cancel invite). An invite
  older than 30 days carries "Stale". No route, permission or stored item
  changes: the lists are joined in the page.
- **`409 ALREADY_INVITED`** (agent decision D-R4-3, 2026-11-27; reason: one email
  holds one invite, and that conflict was reported as `ALREADY_AFFILIATED`,
  whose words describe a member). `POST /api/teams/[id]/members` with an
  email that already has a pending invite answers `ALREADY_INVITED`: "This
  person already has a pending invite." `ALREADY_AFFILIATED` keeps its
  meaning: the person is a member of a team.
- **The team is named only to a caller who may see it** (agent decision
  D-R4-3, 2026-11-27; reason: a Lead must not learn the teams outside its scope).
  Both messages add "to <team>" / "of <team>" when the other team is in the
  caller's scope, and "another team" otherwise.
- **Add by email of a member** (agent decision D-TM2a, 2026-11-30, unit TM2
  diagnosis; reason: the diagnosis found `POST /api/teams/[id]/members` created
  an invite with `201` for an email whose identity is already a member — of
  another team or of this team — an invite that can never bind usefully). The
  route looks the email up first: a member of any team, this one included,
  answers `409 ALREADY_AFFILIATED` (the team named by the rule above) and no
  invite is written.
  The lookup uses the same tenant and person rule as D-TM2d, so an identity
  of another tenant or a non-person (the master user) with the same email
  never blocks an invite; with no tenant configured it skips non-persons only
  and still blocks a member, because a blocking check fails toward blocking
  (TM2 review round 1, B4; agent decision, 2026-12-01). The check always runs
  with the actor the permission check resolved; there is no path to `201`
  without it (B3).
- **The auditor keeps its read of invites** (agent decision D-TM2e,
  2026-11-30, coordinator ruling; reason: the auditor keeps its read — D-R4-4,
  no permission change). With the separate pending section gone, Settings →
  People shows `internal-auditor` the merged member list (members and invite
  rows, "Invited — not a member yet", "Stale") read-only: no Approve, Cancel
  invite, Move or Remove control is rendered. It uses the read routes the
  auditor could already call; no new read scope; every write stays `403`
  before parsing.
- **The candidates route takes no `q`** (agent decision D-TM2b, 2026-11-30;
  reason: the directory search is gone for every role, T-TM2): a `q` in the
  query is ignored, not refused, as a Lead's already was.
- **The accept target for each role** (agent decision D-TM2d, 2026-11-30,
  unit TM2; accepted by coordinator ruling, 2026-11-30; reason: T-TM2 and
  T-R4-1 close the directory pick, while T-INV6 keeps `409` for a target who
  is already a member, which the candidate set leaves out). **Bindable ==
  candidates, for every role:** one shared predicate decides whether an
  identity may be bound to the invite, and `listInviteCandidates` uses the
  same predicate: the identity is named by the invite key, is in the
  invite's tenant, and is a person (a non-person identity, such as the master
  user, is out). An identity outside it is refused with `404` and one
  `denied` record, for a Lead and for `internal-admin` / `internal-org-admin`
  alike, first; nothing is written. Then, unchanged, a privileged target is
  `409 PRIVILEGED_TARGET` for every role (T-INV3) and a self-accept is `403`
  (INV1). The one difference: for
  `internal-admin` and `internal-org-admin` a key-matching identity that is
  already a member answers `409 ALREADY_AFFILIATED` (they may see affiliation;
  it is never bound, and it answers the race where the person joins a team
  between the list and the accept), where a Lead gets `404` and learns nothing
  about membership. The accept route's refusal codes do not change (coordinator
  clarification, 2026-11-30), with one consequence of the order, accepted by
  the coordinator (TM2 review round 1, 2026-12-01): a Lead naming a
  privileged identity that already belongs to a team now gets `409
  PRIVILEGED_TARGET` instead of `404`, because the privileged check runs
  before the affiliation split. Reason: it reveals that the identity is
  privileged — which the privileged refusal already shows for any key-named
  identity — not its membership. T-TM2's "for every role" is read with this
  clarification.

| Test | Proves |
|---|---|
| T-TM1 | The member list shows members and invites; an invite row reads "Invited — not a member yet" with Approve and Cancel invite for a caller who may; stale invites are marked; no separate pending section; the admins list shows admin invites without Approve |
| T-TM4 | A second invite for the same email is `409 ALREADY_INVITED`; `ALREADY_AFFILIATED` for a member of another team; both name the team only when the caller may see it |

**Approve without a sign-in (unit AP1; user, 2026-12-01: "i should be able
to approve without waiting to the user to sign-in. It shouls display a
confrim buttom and add the member to the team. I dont expected every user
to log on this app but team lead should able to manager freendly the member
of their team").** This supersedes three earlier statements: the user's Q5
of 2026-11-18 ("they join at first sign-in"), the "no candidate → no
Approve button" rule of *Approve, a confirmation*, and "A person who has
never signed in cannot be a member yet" in *Placing a person by hand*. An
invite that nobody approves still binds at the first sign-in under the
Joiner rule; pending items still grant nothing.

- **A person without a sign-in (agent decision D-AP-1, 2026-12-01).** When
  Approve finds nobody who has a record under the invite key, it writes the
  person's record: what *Identity at creation* writes for a password user
  (a `local:` id, the email, a display name, no last sign-in) and a user
  record with `status: "no-sign-in"`, `sso.expectedUpn` set to the invite
  key (reserved by an `SsoReservation`, as for a password user), and **no
  password, no setup link and no credential of any kind**. The member
  affiliation is stored under that id. Reason: every member feature is keyed
  by an identity id; the app already stores a person before their first
  sign-in this way (unit UP2), and *SSO reference and binding* already moves
  such a person's team, links and claims to their Entra id. A second kind of
  member with no identity would need every read changed. The record grants
  nothing: no role, no scope.
- **The first SSO sign-in is unchanged (D-AP-2).** The person is bound by
  *SSO reference and binding* (D25): the tenant is the configured one and
  the lower-cased `preferred_username` equals the reserved `expectedUpn`.
  The `email` claim and a guest UPN never match. This is the Joiner's own
  condition, so the person who receives the membership is the one an invite
  would have bound. The bind deletes the `local:` identity and the user
  record becomes `sso-bound` (*Identity at creation*, decision (a)). Known
  limit: where the person's UPN is not the typed email, nothing binds; the
  person signs in as a separate identity with no team, and an
  `internal-admin` resolves it (as for a pending LiteLLM link).
- **Who.** The callers of the accept row, unchanged: a lead in scope,
  `internal-org-admin`, `internal-admin`; never on one's own key. The user
  named the team lead and confirmed it (2026-12-01, Q-AP-1: "Lead too").
  The invite and the confirm stay two steps (user, 2026-12-01, Q-AP-3).
- **Candidates also include people with a record but no Entra sign-in
  (D-AP-3).** A candidate is, in addition to the signed-in Entra identities
  of *Accept a pending invite*, a `local:` identity (a password user or a
  person without a sign-in; never an `sso-bound` user, the master user or a
  dev login) whose user record's sign-in email equals the invite key,
  lower-cased, exactly. With no tenant configured these are the only
  candidates, so Approve works in password mode. The shared bindable
  predicate (D-TM2d) judges both kinds; a lead still sees only unaffiliated
  candidates. Reason: the same callers may already add that identity by id
  (the add-member route with `oid`); an authorised person typed both the
  email and the key, and no token claim takes part; without it a person
  removed from a team could not be approved again. Confirmed by the user
  (2026-12-01, Q-AP-2: "Yes"). SM8 is unchanged: nothing binds at a
  password sign-in.
- **The request and the server's decision (D-AP-4; reason: the client never decides that nobody matches, T-AP-T1).** `POST
  /api/teams/[id]/members/pending/[key]/accept` takes `{ oid, reason? }`
  (unchanged) or `{ withoutSignIn: true, displayName?, reason? }`, never
  both (`400`). `displayName` is optional, with the bounds of the Add user
  dialog's display name, and defaults to the key. With `withoutSignIn` the server reads again, per request: when an
  identity matches the key under the bindable predicate and has no team, it
  answers `409 CONFLICT` ("This person now has a record. Open Approve
  again.") and writes nothing; when a matching identity has a team, it
  answers `409 ALREADY_AFFILIATED` with the add-by-email message (the other
  team named only when the caller may read it). The client never decides
  that nobody matches. *Amended 2026-12-01 (unit AP2): a user record keyed by the invite key is a match (D-AP2-1), and the refusals have their own sentences (D-AP2-3).*
- **Refusals (D-AP-5; reason: the accept route's refusal order, as T-INV2 and T-INV3; amended 2026-12-01, AP1 review round 1: each `denied` record's `code` equals the response's error code — `FORBIDDEN`, `NOT_FOUND`, `BAD_REQUEST`, `CONFLICT` or `ALREADY_AFFILIATED`, *Audit log*, D17).** In order: the permission `403` before the body is
  parsed; id, key and body `400`; the caller's own key `403` (the key equals
  the caller's sign-in email or UPN, lower-cased; T-INV2); a missing invite
  `404`, a replay `409 CONFLICT`; the server's decision above; a key that is
  another identity's usage identity or alias, or a reserved expected UPN,
  `409 CONFLICT`. One `denied` record per refusal that follows the
  permission check, as for the accept route today. The privileged refusal
  (T-INV3) applies where a role can be known: to a candidate. A person
  without a sign-in holds no role by construction.
  On the `oid` flow a missing invite or a replay keeps its earlier answer
  and leaves **no** `denied` record (INV1, unchanged); on the
  `withoutSignIn` flow each of them leaves one (agent decision 2026-12-01,
  AP1 review round 1, W2; reason: the new branch follows D-AP-5's "one
  `denied` record per refusal", while changing the `oid` flow is outside
  this unit). *(Superseded 2026-12-02 by *Approve a person the app already
  holds*, unit AP2, D-AP2-4: a refused approve on either flow — the invite
  changed or removed, or a replay — leaves one `denied` record with its
  `reason`.)*
- **Write (D-AP-6; reason: one transaction, as T-INV4, so a replay or a race writes one person, T-AP-T4).** One `TransactWriteItems`: delete the pending item
  (on its `version` and team), put the user record, the UPN reservation and
  the identity record (each `attribute_not_exists`), check that the email's
  usage key is unowned, put the UI-sourced affiliation under the new id,
  the live-team guard (*Delete a created team*, No orphan), and one
  `affiliation.invite.accept` audit record whose `after` carries the key,
  the team, `personCreated: true` and the reason when sent. Then the link
  step of *Identity at creation* runs (from `PENDING#{email}`; no LiteLLM
  call; a failure never fails the approve). `201` with the affiliation.
- **What such a person is elsewhere (D-AP-7; reason: the record holds no credential, so it must read as an unknown email to sign-in and never count as an admin, T-AP-T3).** A password sign-in or a
  setup attempt with that email answers as an unknown email does (the one
  generic error; no session). The record is never an enabled admin for the
  last-admin guard. The member list, People and the user page show the
  person as any other, with "Not signed in yet" (the identity has no
  `lastSignInAt`); the access review lists them and never as stale or
  inactive (*Identity at creation*). The LiteLLM sync matches them by the
  email, as a password user (SM3). Settings → Access → Password users lists
  the record as **No sign-in** with two actions for an `internal-admin`:
  **Send setup link** (the existing reset, with recent authentication, only
  while password sign-in is on; the status becomes `enabled`, setup pending)
  and **Delete** (the existing delete). Enable and disable are refused for
  such a record (`409 CONFLICT`): there is no sign-in to switch. Removing
  the person from the team is the existing remove; the record stays.
- **The member reads carry a flag, not a time (agent decision, 2026-12-01,
  unit AP1).** The team members read (`GET /api/teams/[id]/members`) and the
  LiteLLM team members read add `signedIn: boolean` to each member row
  (`false` when the identity has no `lastSignInAt`), from which the row shows
  **Not signed in yet**. They never carry the sign-in time. Reason: a lead
  reads these routes, and the last sign-in time of each member is not
  something the lead needs or could read before (data minimisation; People
  and the user page, read by admins, already show the time).
- **Not a password user until a setup link is sent.** *Password users* —
  *Accounts* ("Only an `internal-admin` creates … a password user") concerns
  records that can sign in. Approve creates no credential, so it needs no
  recent authentication.

Threats T-AP-T1 to T-AP-T5 (the *Test* column of each names the test row below) are
rows of *Threat model*, and one residual risk is in *Residual risks*.

| Test | Proves |
|---|---|
| T-AP1 | Approve without a sign-in by a lead in scope, `internal-org-admin` and `internal-admin`: `201`; the pending item is gone; the user record (`no-sign-in`, no credential field), the identity (no `lastSignInAt`), the UPN reservation and the UI-sourced affiliation exist; one `affiliation.invite.accept` record with `personCreated` |
| T-AP2 | Refusals, the complete table: no permission `403` before parsing for every other role; a lead of another team the missing-team `404`; the caller's own key `403`; `oid` with `withoutSignIn` `400`; an unknown key `404`; a replay `409`; one `denied` record each |
| T-AP3 | The server decides: with a matching unaffiliated identity (an Entra identity by UPN; a `local:` one by email) `withoutSignIn` answers `409 CONFLICT` and writes nothing; with a matching affiliated identity `409 ALREADY_AFFILIATED`, the team named only when readable |
| T-AP4 | Collisions: the key is another identity's usage identity or alias, or a reserved expected UPN → `409`, nothing written; two approves at once create one person, the other `409` |
| T-AP5 | The first SSO sign-in: same tenant and UPN → the membership, links and claims are under the Entra id, the `local:` identity is gone, one `identity.bind.sso`; another tenant, a guest UPN, or an `email` claim equal to the key with another UPN → no bind and no team |
| T-AP6 | No sign-in: a password sign-in and a setup attempt with that email fail with the generic error, as an unknown email; no session; the record is not counted as an enabled admin |
| T-AP7 | Candidates: a `local:` identity whose sign-in email equals the key is a candidate with a tenant configured and without one; another email, an `sso-bound` user and the master user are not; a lead gets only unaffiliated ones; accept with that `oid` keeps every refusal (a privileged grant `409`) |
| T-AP8 | After the approve: the member row and People show "Not signed in yet"; the link from `PENDING#{email}` is made with no LiteLLM call, and a link failure does not fail the approve |
| T-AP9 | Settings → Password users lists the record as "No sign-in" with Send setup link (admin, recent authentication, only while password sign-in is on) and Delete; enable and disable are not offered and the routes refuse them (`409`); after a setup link the status is `enabled`, setup pending |

**Approve a person the app already holds (unit AP2, 2026-12-01).**

**The report (user, 2026-12-01).** Approving a person "imported via sync
from litellm" into a new, empty team showed the name field and then "This
changed since you loaded it, or it clashes with an existing entry."

**The cause, read from the code.** The dialog shows the name field when no
identity matches the key. The server then creates a new person in one
transaction, which refuses when a record keyed by that email already
exists: a user record, a UPN reservation or a usage-key claim. The
question "does an identity match" reads identity records; the create's
conditions read other records. A person held only in those records can
never be approved, and every such refusal answers with the catch-all
sentence. One case is known by this spec: a password user created before
unit UP2 has a user record and no identity record ("nothing is
backfilled"), and the LiteLLM sync still lists and links such a person.
[Not confirmed on the user's data, which the planner cannot read; the
unit's first step reproduces it.]
  AP2's first step reproduces case (a) (a user record with no identity
  record, an empty created team) in `temp/run-<slug>/repro.md` before any
  code changes. If the approve does not give the catch-all, the unit stops
  and reports, and D-AP2-1 and D-AP2-2 are not built. The user's answer to
  Q-F2-1 (2026-12-01, "Yes, that's it"): the person is listed in Settings
  → Access → Password users and not in Users → People. That is an
  observation, not a reproduction.

- **D-AP2-1 — The user record is a match.** A user record keyed by the
  invite key whose status is not `sso-bound` is a match whether or not its
  identity record exists. Candidates and the accept route share this, as
  they share D-AP-3. The candidate shows the record's display name and
  "Never signed in". [The person exists; creating a second one would
  split them in two.]
- **D-AP2-2 — The identity record is restored in the approve.** When the
  chosen match has no identity record, the accept transaction writes it
  under the record's own `local:` id, exactly as *Identity at creation*
  does, on the condition that it does not exist, with the membership under
  that id and one `affiliation.invite.accept` record carrying
  `identityRestored: true`. No credential, status, setup link or
  reservation changes. Other older records are not backfilled (UP2 stands). [Reason: the person then appears in People and in the team through the one write that already holds the match, with no second backfill path.]
- **D-AP2-3 — No catch-all for the approve.** Each refusal has its own
  sentence, shown as sent; none names another person [reason: one sentence for six causes told the user nothing to act on]:

  | Case | Code | Sentence |
  |---|---|---|
  | The invite changed or was removed since the dialog opened | `409 CONFLICT` | "This invite changed. Close and open Approve again." |
  | Somebody now matches (D-AP-4) | `409 CONFLICT` | "This person now has a record. Open Approve again." |
  | The address is the reserved sign-in name of a different user record | `409 CONFLICT` | "This address is reserved as another user's single sign-on name. Ask an administrator." |
  | The address is claimed as a usage identity or alias of another person | `409 CONFLICT` | "This address is already linked to another person's usage. Ask an administrator." |
  | The user record is `sso-bound` and its Entra identity does not match the key | `409 CONFLICT` | "This person signs in with single sign-on under another address. Add them with that address." |
  | The person is already in this team (a replay) | `409 CONFLICT` | "This person is already a member of this team." |

  The server finds the case by reading the records again after the
  transaction is refused; it never guesses from the failed index alone.
- **D-AP2-4 — The denied record says why.** The `denied` record of a
  refused approve carries `reason`: `invite-changed`, `now-matches`,
  `upn-reserved`, `usage-key-claimed`, `sso-bound-other-address`,
  `replay`. It holds no address other than the invite key. This holds
  on both body kinds: a refused `{ oid }` approve (the invite changed or
  removed, a replay) now leaves one `denied` record too (agent decision
  2026-12-02, unit AP2 red; reason: D-AP2-4 names "a refused approve",
  and the replay row of D-AP2-3 applies to either kind).
  The candidate row of a held person (D-AP2-1) carries `signedIn: false`
  in the candidates read, from which the dialog shows "Never signed in";
  the field is omitted on the other candidates (agent decision 2026-12-02,
  unit AP2 red; reason: the dialog needs a signal, and an absent field
  keeps the existing candidate rows exact).
- **D-AP2-5 — Unchanged.** Who may approve, the caller's own key, the
  privileged-target rule, the lead's rule for an affiliated target, the
  bind at the first SSO sign-in, and that Approve never writes a
  credential.

| # | Threat | Mitigation | Test |
|---|---|---|---|
| T-APH-T1 | Disclosure: a refusal tells a lead who holds an address | The sentences and the denied record name nobody | T-APH-6 |
| T-APH-T2 | Elevation: the restore gives a sign-in to a record that had none, or changes one | The restore writes only the identity record; credential fields are untouched | T-APH-3 |
| T-APH-T3 | Tampering: the client names a user record's id it was not offered | The server computes the matches again; an id outside them is the `404` of T-AP2 | T-APH-4 |

| Test | Proves |
|---|---|
| T-APH-1 | The report, reproduced: a user record with no identity record, a pending LiteLLM link or a moved link, a created empty team. Before the unit the approve answers the catch-all; after it the candidate is listed |
| T-APH-2 | Approving that candidate: one transaction writes the identity record and the membership, removes the invite, one audit record with `identityRestored: true`; the person appears in People and in the team |
| T-APH-3 | The restore changes no credential field, status, setup link or reservation; the person's password sign-in works as before |
| T-APH-4 | The server decides: an `oid` that is not among the matches is `404` with a denied record; two approvers, one wins |
| T-APH-5 | Each row of the refusal table: its code, its sentence, nothing written, the `reason` on the denied record |
| T-APH-6 | No sentence and no denied record names another person or address |
| T-APH-7 | The dialog shows each sentence as sent, and "Never signed in" on a restored candidate |
| T-APH-8 | E2E: add by email a user who has a record and no identity, approve, the member row shows |

**Team leads from the member list (unit TL1, 2026-12-01).**

The user, 2026-12-01: "upgrade an existing member from regular to admin
or team lead … easy select a member … also it should allow me to
downgrade to regular user"; "nothing about invitation, just straight
forward change".

- **D-TL-1 — Pick, do not type.** Team edit → **Team leads** lists every
  member of the team and every current lead, each with a role: *Team
  lead* or *Member*. **Make team lead** on a member grants the team scope
  by the person's id at once (the existing `POST /api/teams/[id]/admins`
  with `{ oid }`). No pending item is written and no text speaks of an
  invitation. [Reason: the user asked for a straight change of role, and a grant by `oid` cannot match another identity.]
- **D-TL-2 — Back to a regular member** (agent decision, the default of Q-F2-3; the user kept the defaults, 2026-12-01). **Make regular member** on a
  lead added here revokes the scope (the existing `DELETE`, with the
  version), after one confirmation that names the person [a person loses
  the management of the team; the existing Revoke already confirms]. A
  lead who is not a member reads **Remove as lead**.
- **D-TL-3 — No action** on a lead managed in Entra ("Managed in Entra"),
  and none on the caller's own row (the UI rule "never on one's own
  scope" is stricter than the *Permission matrix*, which limits it to a
  Lead).
- **D-TL-4 — Someone outside the team.** `internal-admin` and
  `internal-org-admin` also get a search of the people directory (from 2
  characters, at most 8 results) with **Make team lead** on a result. A
  lead does not get the search [a lead cannot read the directory].
- **D-TL-5 — No new lead invitations for a team** (agent decision, the default of Q-F2-2; the user kept the defaults, 2026-12-01; reason: a pick from the members replaces typing an address, and a lead with no record is added as a member first). The email field is
  removed from Team edit. A person with no record is first added to the
  team (*Approve without a sign-in*), then made a lead. Pending lead
  invitations that already exist stay listed with **Cancel invite** until
  none is left. The route keeps its `{ emailOrUpn }` body. In Settings →
  Access the same list and search lead, for the members of the team the
  section shows (the `?team=` fallback of *Team page, round 4*); the email field stays there,
  below them, as "Invite someone who has no record yet", for department
  scopes. *(Agent decision, 2026-12-02, TL1 review W1, unit DP1; reason:
  the title of this decision is "no new lead invitations for a team", so
  a team chosen in Settings → Access, by `?team=` or the picker, shows the
  list and the search without the email field, as Team edit does; the
  field stays only for a department scope, where no member list exists.)*
  The status line follows every change of role, also after **Make regular
  member** and **Remove as lead** ("Jane Doe is no longer a team lead of
  Platform"), and the team rows say "team lead", never "admin" ("Invited —
  not a team lead yet"; the cancel dialog "… become a team lead"). The
  remaining email form, which serves a department scope only, says
  **Add department admin** and "becomes a department admin at their first
  sign-in" (TL1 review W2, W3; DP1 review nit, 2026-12-02: the form grants
  a department scope, not a team lead).
- **D-TL-6 — Unchanged.** Who may grant and revoke; the routes; the audit
  records `adminscope.grant` and `adminscope.revoke`; the LiteLLM team's
  own admins, which this never writes.
- **D-TL-7 — One row per person** (unit TL2, user report 2026-12-02: the
  same person showed twice, once as a member and once as "Invited — not an
  admin yet"; coordinator decision; reason: the list is a list of people).
  A pending lead invitation whose `emailOrUpn` equals a person's email
  (trimmed, case-insensitive) shows on that person's row as a muted
  **Lead invitation pending**, not as a row of its own. *(Agent decision,
  2026-12-02, DP1+TL2 review; reason: member rows carry no UPN, so the
  match is on the email only. An invitation keyed by a UPN that differs
  from the email stays visible on its own row, so nothing is hidden.
  Remaining edge: one person's email equal to another identity's UPN shows
  that invitation on the email holder's row.)*
- **D-TL-8 — Make team lead clears the matching invitation** (coordinator
  decision; reason: no route or permission change keeps this a UI fix, and
  a stale invitation is harmless if its cancel fails). On such a row
  **Make team lead** grants by `oid`, then cancels the matching invitation
  through the existing `DELETE` with its version: two calls from the
  client, no route change. A failed cancel is shown and the grant stands.
  The row also offers **Cancel invitation**.
- **D-TL-9 — Other matches.** An invitation matching a person who is
  already a lead is not shown, and is cancelled the next time that row
  changes; an invitation matching nobody keeps its own row with **Cancel
  invite** (D-TL-5). Known limit: a hidden invitation still binds at the
  person's sign-in; it is hidden only while the person is a lead, so once
  they are revoked by any path it shows again as **Lead invitation
  pending** and an admin can cancel it.

| Test | Proves |
|---|---|
| T-TL1 | The list: every member and every lead, the role of each, SSO-managed and the caller's own row without an action |
| T-TL2 | Make team lead sends `{ oid }`, the role changes at once, no pending item exists, no invitation text is shown |
| T-TL3 | Make regular member: the confirmation, the `DELETE` with the version, the role changes; a stale version shows the conflict sentence and re-reads |
| T-TL4 | The search: only for the two admin roles; a lead's page makes no directory request; a result outside the team can be made a lead |
| T-TL5 | Team edit has no email field; an existing pending lead invitation is listed with Cancel invite; with none, nothing about invitations is rendered |
| T-TL6 | The routes' permissions are as before: a lead on its own row `403`, a lead of another team `404` (the existing route tests, unedited) |
| T-TL7 | A scope granted to a person without a sign-in moves to the Entra id at the first SSO sign-in, with the person's other items |
| T-TL8 | E2E: make a member a lead and back, by mouse and by keyboard; axe |
| T-TL9 | One row per person: a member with a pending lead invitation for their email (any case, outer spaces) is one row with "Lead invitation pending", never a second invitation row |
| T-TL10 | Make team lead on that row posts `{ oid }`, then `DELETE`s the matching invitation with its version; the row reads Team lead with no invitation; a failed cancel shows its message and the role stays Team lead |
| T-TL11 | Cancel invitation on that row deletes only the invitation (with its version); the person stays a member |
| T-TL12 | An invitation matching an existing lead is not shown and is cancelled on that row's next change; an invitation matching nobody keeps its own row with Cancel invite |

**Mover.** Moving a member to another team needs authority over **both**
teams; it is **one atomic transaction** (`TransactWriteItems` with the
`version` condition) with one `affiliation.move` audit record; it **removes
the team-scope admin on the source team** in the same transaction (other
scopes are unaffected); it is refused for an SSO-sourced affiliation (`409
MANAGED_BY_SSO`). Adding a user who already has a member team returns `409
ALREADY_AFFILIATED` — use move.

**Leaver.** A user disabled in Entra cannot sign in, so their items grant
nothing. **Stale** items are pending items not bound after 30 days, and
affiliations, admin scopes and in-app grants whose user has not signed in
for 90 days (decision D2); the access review flags them. Settings lists the
pending and stale items in 4R.4, behind a scoped read route filtered by the
management-read rule and paginated with the opaque cursor (D34, reversed by
the user 2026-11-15; Design System — *Settings Page*).

**Permission matrix:**

| Action | `internal-admin` | `internal-org-admin` | `internal-team-admin` (department scope) | `internal-team-admin` (team scope) | Others |
|---|---|---|---|---|---|
| Add an unaffiliated user (or pending email/UPN) as member | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope | ✗ |
| Accept a pending invite (bind to a signed-in identity; unit INV1, user, 2026-11-18; including without a sign-in, unit AP1, user, 2026-12-01) — never one's own invite | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope | ✗ |
| Grant or remove a team-scope `internal-team-admin` (chosen from the member list, unit TL1; the permission is unchanged) | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope; never their own scope (grant or remove) | ✗ |
| Grant or remove a department-scope `internal-team-admin` | ✓ | ✓ | ✗ | ✗ | ✗ |
| Remove a member | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope | ✗ |
| Move a member to another team | ✓ | ✓ | ✓ both teams in scope | ✗ (remove; the destination admin adds) | ✗ |
| Edit visibility | ✓ | ✓ | ✓ dept, its cap and its teams | ✓ teams in scope | ✗ |
| Grant or revoke `internal-org-admin` / `internal-admin` | ✓ **only** | ✗ | ✗ | ✗ | ✗ |
| LiteLLM operation toggles (incl. reset) and team links (LiteLLM LD24; user, 2026-11-16, extending D14) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Read one person's global roles and usage identities on the user page (`GET /api/identities/[oid]`; unit US2, D-US11 — **the user's decision, 2026-11-23**; read only: the writes stay in the `internal-admin` rows; `internal-auditor` reads too) | ✓ | ✓ read only | ✗ | ✗ | ✗ (auditor ✓ read) |
| Create an app team (`POST /api/teams`; management improvements D6, user, 2026-11-17) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Name a new department when creating or editing a team (`POST /api/teams`, `PATCH /api/teams/[id]`; unit DP1, user, 2026-12-02) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Edit a created team: name, department (`PATCH /api/teams/[id]`; unit TP1, user, 2026-11-25) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Delete a created team, only an empty one (`DELETE /api/teams/[id]`; unit TD1, user, 2026-11-27, Q-R4-2) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Create, approve or remove a person's LiteLLM user link (`litellmUserId`; never on their own identity; D16, user, 2026-11-17) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Create a LiteLLM user and link it (`POST /api/litellm/users`; D16; OSS only, and only when SSO is not enabled — user, 2026-11-18, unit LW1; with SSO enabled `403 OPERATION_UNAVAILABLE` after the permission check) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Preview and run the LiteLLM user sync (`GET`/`POST /api/identities/litellm-sync`; units SYNC1, SYNC2; user, 2026-11-18: "On demand and scheduled"; the scheduled run is actor `system`) | ✓ | ✓ | ✗ | ✗ | ✗ (`internal-auditor` ✗ `403`) |
| Read pending LiteLLM links (`GET /api/identities/pending-links`; SYNC1) | ✓ | ✓ | ✗ | ✗ | `internal-auditor` ✓ read |
| Remove a pending LiteLLM link (`DELETE /api/identities/pending-links`; SYNC1) | ✓ | ✓ | ✗ | ✗ | ✗ |
| Configuration (everything else in *Configuration* above) | ✓ | ✗ | ✗ | ✗ | ✗ |
| Request a budget reset for **one's own** member budget (unit M4; MG-D11; user, 2026-11-17) | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | member of a linked team: ✓ own; `internal-auditor` ✗; no member team ✗ |
| Approve or deny a budget reset request (unit M4; MG-D12) — never one's own request | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope | ✗ |
| Reset a member's spend or budget by LiteLLM ids (`POST /api/litellm/proxy-teams/[litellmTeamId]/members/[litellmUserId]/reset-spend`, `/reset-budget`; unit RS2, user, 2026-11-19; LiteLLM LD39) | ✓ every LiteLLM team, linked or not | ✓ every LiteLLM team, linked or not | ✓ members of the LiteLLM team linked to a team in scope; else `403` | ✓ same | `internal-auditor` ✗ (`403`); member, viewer ✗ |
| Reset a LiteLLM user's spend across all of LiteLLM (`POST /api/litellm/users/[litellmUserId]/reset-spend`; RS2, user: Q17 "Admin and org-admin" for a user in no team, Q19 "leads too") | ✓ any LiteLLM user (linked or not, in a team or not) | ✓ any LiteLLM user | ✓ only a user who is a member of a LiteLLM team linked to a team in scope; otherwise `404`, the unknown-user body | ✓ same | `internal-auditor` ✗ (`403`); member, viewer ✗ |
| Read a LiteLLM team's members (`GET /api/litellm/proxy-teams/[litellmTeamId]/members`; RS2, D-RS6) | ✓ | ✓ | ✗ `403` | ✗ `403` | `internal-auditor` ✓ (reads, resets nothing); member, viewer ✗ |
| Request a key (`POST /api/litellm/key-requests`; unit L7, 2026-12-01; LiteLLM — *Key requests (L7)*): a member of a linked team, for a key of their own in that team | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | ✓ own, as a member of a linked team | member of a linked team: ✓ own; `internal-auditor` ✗; otherwise `403` before parsing |
| Approve or reject a key request (`POST …/key-requests/[id]/approve`, `/reject`; L7): the callers of `generateMemberKey` on the team — never the requester (Q-R6-2, user, 2026-12-01) | ✓ | ✓ any team | ✓ teams in scope | ✓ teams in scope | ✗ |
| Reveal a requested key (`POST …/key-requests/[id]/reveal`; L7): the requester only, on their own approved request | requester only | requester only | requester only | requester only | requester only; anyone else `404` |
| Monthly statement (`GET /api/finance/statement`; unit L8, 2026-12-01; LiteLLM — *Monthly statement (L8)*): organisation callers the whole statement; a lead its teams, LiteLLM-reported figures only (Q-R6-3, user, 2026-12-01) | ✓ whole organisation | ✓ whole organisation | ✓ teams in scope, LiteLLM-reported figures only | ✓ teams in scope, LiteLLM-reported figures only | `internal-auditor` ✓ whole organisation; otherwise ✗ `403` |

**Reset by LiteLLM ids (unit RS2; added 2026-11-19; LiteLLM spec LD39).**
The three write routes and the one read above are keyed by LiteLLM ids, so
a LiteLLM user with no app identity, or a member of an unlinked LiteLLM
team, can be reset. Each checks, in order: the session (`401`), the matrix
permission (`403` before parsing, one `denied` record), the path ids, the
operation toggle, then the target. A target outside the caller's reach is
the same `404` body as a missing one (LiteLLM LT5): a Lead learns nothing about
people outside their teams. A privileged LiteLLM user or the service user is
`409 PRIVILEGED_TARGET` with no write. The `oid` routes (`/api/litellm/teams/[teamId]/members/[oid]/reset-spend`,
`/reset-budget`) keep their matrix rows and M4's approvals still use them.
Each reset writes one audit record and one ledger item (Data Model —
*BudgetReset*); a reset with no `oid` counts for nobody. New audit action
`litellm.user.reset-spend` (spend before and after), appended to
`AUDIT_ACTIONS` with the existing `litellm.member.reset-spend`.

*Tests (T-RS1–T-RS8; source: implementation-phases — RS2, plan 2026-11-18 §3 RS2; threat rows LT35–LT37).*

| Test | Proves |
|---|---|
| T-RS1 | The gateway sends `/user/update` with exactly `user_id` and `spend: 0`; any other field or value fails the schema and nothing is sent (LT35). A structure test: `/user/update` is used by `resetUserSpend` only, `/user/delete` by nothing |
| T-RS2 | The user-level route: admin and org-admin `200` for a linked user, an unlinked user and a user in no team; a Lead `200` for a member of a team in their scope, and `404` (the unknown-user body) for a user in no team or only in other teams; an auditor `403` before parsing, with one `denied` record; the operation off `403` |
| T-RS3 | The member routes: a Lead in scope `200` for a member with no app identity; a Lead out of scope, or on an unlinked LiteLLM team, `403`; org-admin and admin `200` on a linked and on an unlinked team |
| T-RS4 | A user who is not a member of that team, or an unknown id: `404` with the same body, no LiteLLM write (LT37) |
| T-RS5 | A privileged LiteLLM user or the service user (by its `proxy_admin` role): `409 PRIVILEGED_TARGET`, no write (LT36) |
| T-RS6 | Each reset writes one audit record and one ledger item, also with no `oid`; the `oid` routes and M4's approval still pass the ledger contract |
| T-RS7 | UI: the button on every LiteLLM users row; a LiteLLM team's members with the two actions for admin and org-admin and none for the auditor; no button while the operation is off; the lead's Team-page reset, both scopes |
| T-RS8 | The members read: admin, org-admin, auditor `200`; a lead `403`; at most 200 members, `truncated: true` above |

**Budget reset requests (unit M4; added 2026-11-17; MG-D11 to MG-D13 in the
[LiteLLM spec](2026-11-10-litellm.md)).** A request is a new write for a
role that writes nothing today, so it has its own row and its own toggle
(`requestBudgetReset`, default on; a request alone changes nothing in
LiteLLM). The requester is the caller's own member affiliation, never a
body field; a caller with no member team gets `403` before parsing with one
`denied` record. `internal-auditor` stays read-only and cannot request
(*Roles*). Approve and deny reuse the `member` matrix write of the reset
routes (`lib/api/matrix-route.ts`, `decideWrite`), so a request or a
notification never widens who may reset (BR1); the requester is refused
`403` even when in scope (BR2). Every check runs **at the decision** (BR4).
In `prod`, before the per-user approval, the team list read shows the
requester's name, email and reason only to the deciders; the Auditor sees
counts only (LiteLLM spec MG-D12, amended 2026-11-18, Q-W2).
Role × operation, signed in (`401` everywhere unsigned, asserted by the
route-contract suite); "Lead" has a team or department scope on the
request's team, "member" is a plain affiliation to that team:

| Route | Admin | org-admin | Auditor | Lead | Lead, other team | member | Viewer, no team |
|---|---|---|---|---|---|---|---|
| `POST /api/budget-reset-requests` (own member team) | ✓ if a member of a linked team, else `403` | as Admin | 403 | as Admin | as Admin | ✓ | 403 |
| `GET /api/budget-reset-requests?teamId=` | ✓ | ✓ | ✓ | ✓ | 404 | 404 | 404 |
| `GET /api/budget-reset-requests/mine` | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own (`eligibility.reason: "no-team"`) |
| `POST /api/budget-reset-requests/[id]/approve`, `/deny` | ✓ | ✓ | 403 | ✓ | 404 | 403 | 403 |
| the requester, whatever the role, on their own request | 403 | 403 | 403 | 403 | — | 403 | — |
| `GET /api/notifications`, `POST /api/notifications/read` | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own | ✓ own |
| `GET /api/budget-resets` (slice B, MG-D10) | ✓ every team | ✓ every team | ✓ every team | ✓ teams in scope | other teams absent | own only | own only |

New audit actions (appended to `AUDIT_ACTIONS`, `packages/shared`):
`budgetreset.request.create`, `budgetreset.request.approve`,
`budgetreset.request.deny`. An approval also writes the existing
`litellm.member.reset-spend` record (the LiteLLM change, actor = the
approver). Expiry and mark-read are not audited (no person acts; own state).
No new error code: `409 CONFLICT` (an open request exists, the request is
not open, the team is not linked, the person is not a member of the LiteLLM
team), `403 FORBIDDEN`, `403 OPERATION_DISABLED`, `404 NOT_FOUND`.

**Identity links** (shared contract): `usageIdentities[]`, `aliases[]`,
`litellmUserId`, per `oid`, `internal-admin` only. An alias or usage
identity belongs to one person (duplicate → `409`). A link holds at most
that person's **own canonical email** as a person-kind key
(*Canonical usage identity*), and only in `usageIdentities[]`. Any other
person-kind key — a syntactically valid email, or an ARN whose session name is
one — returns `409`, whether or not another identity owns it, and so does any
person-kind alias, the own email included; non-person keys are accepted
(agent decision, 2026-11-16: a stored unowned email would show its
holder that person's usage once they sign in, T16; confirmed D27). Links show a
person their own usage and **never grant access**.

**Create and link only without SSO (D16, user, 2026-11-18, unit LW1; the button reads "Create LiteLLM user" from 2026-11-25, unit UP1).**
Create-and-link (`createUser`) is offered only when SSO is not enabled
(the user: "only when SSO is not enable"; "enabled" means Entra ID sign-in
is configured, `AUTH_MICROSOFT_ENTRA_ID_ID` set, read by one function in
`lib/auth/`; agent decision, 2026-11-18). The gate refuses it with
`OPERATION_UNAVAILABLE` before any LiteLLM call; the permission check
runs first. Link, Unlink, `addTeamMember` and `removeTeamMember` are
unchanged.

**LiteLLM user links (management improvements D16, 2026-11-17; unit M3).**
*Amends "per `oid`, `internal-admin` only" for `litellmUserId`.* The
LiteLLM user link is written by `internal-admin` or `internal-org-admin`
(user, Q4) through `PUT`/`DELETE /api/identities/[oid]/litellm-link`; the
usage identities and aliases stay `internal-admin` through
`PUT /api/identities/[oid]/links`. ~~Both routes write `litellmUserId`
through one domain function, so the same rules hold:~~ *Amended
2026-11-18 (M3 review B1, agent decision under the coordinator's ruling):*
only the `litellm-link` routes set, change or remove `litellmUserId`.
`PUT /api/identities/[oid]/links` refuses a `litellmUserId` that differs
from the stored one (setting a first one, changing it, or dropping it)
with `409 CONFLICT` pointing to the `litellm-link` route — nothing is
written, including on the caller's own `oid` (the own-`oid` `403` stays on
the `litellm-link` routes, where the link can change); an unchanged id
passes through with an alias or usage-identity edit. Reason: one write
path for the link, so the rules below always hold:

- **One-to-one.** A `LiteLLMUserClaim` item (*Data model additions*) is
  written in the same transaction as the link and its audit record; a
  LiteLLM user already claimed by another identity returns `409 CONFLICT`.
- **Never on oneself** (agent decision: the precedent "never on themselves",
  *Roles*): a caller linking or unlinking their own `oid` gets `403
  FORBIDDEN` before parsing, with one `denied` record.
- **Match** (`mode: "match"`): the LiteLLM user's `user_email`, read by
  the server with `getUser`, equals the identity's verified canonical email,
  else `409`. It is shown as a suggestion and written only after an
  approval click in a dialog that names both sides; ~~nothing is linked
  automatically (D27)~~. *Amended 2026-11-18 (user: "the user from litellm
  must be sync to management users"; "On demand and scheduled"; "If the
  user from sso exists in litellm with same email or id, it should be
  automatically linked because it is the same user").* The **LiteLLM user
  sync** (below) and the sign-in link also write links, with no click per
  person, on an exact match only. Everywhere else nothing is linked
  automatically, and this route's **Match** keeps its approval click. The
  match comparison is **one function**, shared by this route and the sync
  (agent decision, 2026-11-18, review change V6; reason: two comparisons
  drift apart, T-SY1). On `main` the route compares the two emails inline
  (`ownEmail(oid)` against the target's email in
  `app/api/identities/[oid]/litellm-link/route.ts`); unit SYNC1 moves that
  comparison into one function in `lib/data/access/` that the route and
  the sync both call, and records its name here.
- **Manual** (`mode: "manual"`, emails differ): a written reason of 1–280
  characters is required (`400` without it) and stored in the audit record.
- **Privileged targets refused:** a LiteLLM user whose `user_role` is not
  `internal_user` or `internal_user_viewer`, or the service user, returns
  `409 PRIVILEGED_TARGET` (LiteLLM spec LT18), because the link shows that
  user's spend and key metadata to the person.
  *Amended 2026-12-09 (user, LK-D1: "Allow same-email links only"):* in
  `match` mode a `proxy_admin` or `proxy_admin_viewer` target is linked
  when its email equals the identity's verified canonical email, because
  the link then shows a person only their own LiteLLM spend. A `manual`
  link to such a user, any other or missing role, and the service user
  (`svc-llm-usage-lens`, LiteLLM spec LD3; refused by id before any
  LiteLLM call) stay `409 PRIVILEGED_TARGET`. The link changes nothing
  in LiteLLM: member, key and reset writes keep their own privileged
  refusal (LT18), so an admin target is still never reset or given a key
  by the dashboard.
- **Recent authentication:** the link routes keep the rule
  `PUT /api/identities/[oid]/links` has today — none (D33 excludes links).
- Each write is audited (`identity.litellm-link.set` /
  `identity.litellm-link.remove`, with mode, both ids and the reason); the
  auditor reads.
- (agent decision, 2026-11-18, unit M3: the audit action names and the snapshot keys `mode` and `reason` are added to the shared lists so the record carries them, T17.)
- (agent decision, 2026-11-18, unit M3: the link item keeps the last `mode` and `reason`, so a remove audits them in `before`; they never leave the server.)
- (agent decision, 2026-11-18, unit M3: every write of a link that holds a `litellmUserId` also puts its claim, which adds the missing claim of a link stored before M3; releasing a claim that does not exist is not a conflict.)
- (agent decision, 2026-11-18, unit M3: the own-`oid` refusal of the link routes reads the path `oid` in the permission step, before the body is parsed, and writes one `denied` record; `POST /api/litellm/users` does it after parsing, the `oid` being in the body.)
- (agent decision, 2026-11-18, unit M3: each directory row carries `linkVersion`, the `IdentityLink` version the link writes must send; an unlinked row reads 0.)
- (agent decision, 2026-11-18, unit M3: like every LiteLLM route, the link writes answer `403 OPERATION_UNAVAILABLE` in open access mode, LT11.)

**LiteLLM user sync (user, 2026-11-18: "the user from litellm must be sync to management users"; "On demand and scheduled"; units SYNC1, SYNC2).**
The sync reads LiteLLM's users (`searchUsers`, page by page; `getUser` to
confirm one user) and the linked LiteLLM teams (`getTeam`), and brings them
into the dashboard. One server-only function, `runLiteLLMUserSync`
(`lib/litellm-user-sync/run.ts`, with no `next/*` import in its module
graph), serves the on-demand routes and the scheduled job, so both apply the
same rules.

**The user's rules (user, 2026-11-18; relayed by the coordinator,
2026-11-24).**
- **The sync never writes to LiteLLM** ("It should not remove users from
  litellm"; "this app should not remove or add user to litellm"). It calls
  only the read operations `searchUsers`, `getTeam` and `getUser`, and never
  removes, creates or edits a LiteLLM user, team, membership, key or budget
  (S16; T-SY11). The shipped operations `addTeamMember`, `removeTeamMember`
  and `createUser` are outside the sync and unchanged (user, 2026-11-18:
  "ok"; `createUser` only without SSO, unit LW1).
- **A person is linked automatically by Entra id or email** ("If the user
  from sso exists in litellm with same email or id, it should be
  automatically linked because it is the same user"), on an exact match
  only (S20, S21; *Same person* below).
- **A person is placed in a team only if that team is linked to an existing
  LiteLLM team** (user, 2026-11-18; *Teams* below). An unlinked app
  team, an app team whose LiteLLM team no longer exists, and a team unknown
  to the directory place nobody.
- **Deleting keeps spend and usage (user, 2026-11-18).** No delete in the
  dashboard — a password user, a link, a placeholder, a membership —
  deletes usage rollups, LiteLLM spend, the budget-reset ledger or an audit
  record. LiteLLM spend is read live from LiteLLM, so what LiteLLM itself
  deletes is outside the dashboard's control (`docs/future-improvements.md`).
  (S22; Design System — *Deleting is not erasing*.)

**Decided by the user (2026-11-18).** The sync creates no sign-in: a LiteLLM
user with no dashboard identity is added as a pending link, "with option to
invite" (the option is unit INV2). A person in two or more linked LiteLLM
teams gets no team automatically. There is no schedule until the deploy
input is set.

*Who.* `internal-admin` and `internal-org-admin` run it on demand
(`GET`/`POST /api/identities/litellm-sync`); the scheduled run has the actor
`system`. The operation `syncLiteLLMUsers` (LiteLLM spec) switches both off.

**The two sign-in modes (user, 2026-11-18, relay P15).** The user's
description:

> there are two ways to login to the app: SSO enabled: user creation is
> automatic when they log in the first time with the correct SSO values. But
> it allows adding new users to the app, and when a user comes via SSO, the
> user profile/record is updated with the Entra ID. User/password (no Entra
> ID enabled): standard user/password login and manual creation of users.

Checked against *Pre-SSO mode*, *Password users*, *SSO reference and
binding* and the Joiner rule: the sync contradicts neither mode. The rules
below tighten the match; they open nothing (agent decisions SM1–SM9,
2026-11-18, with the reason given in each).
- **SM1 — One definition of the mode.** "SSO enabled" means Entra ID
  sign-in is configured in this deployment: `isSsoEnabled()` in
  `lib/auth/sso-mode.ts` (unit LW1; LiteLLM spec — `createUser`). The sync,
  the invite actions and the user page call it on the server and hand the UI
  plain flags; no route or component reads the variable. The password
  sign-in switch (D24) does not change the mode: with SSO on and the switch
  on, password users still exist until they are bound, and SM4 and SM5 cover
  them.
- **SM2 — SSO mode, first sign-in.** Unchanged: the first Entra sign-in
  creates the person. The order inside that sign-in is fixed: (1) *SSO
  reference and binding* (D25) for a user added by hand, (2) the Joiner for
  a pending invite, (3) the LiteLLM link. Reason: the link must see the
  identity after it has been merged.
- **SM3 — The email key depends on how the person signs in** (pins "the
  identity's verified canonical email"). For an Entra identity it is the
  **UPN** (`preferred_username`), tenant-checked; a guest UPN (`#EXT#`) and
  the token's `email` claim never match. For a password user it is the
  **sign-in email** an `internal-admin` typed. Reason: the spec already
  refuses the `email` claim as a bind key (Joiner, amended R2 2026-11-12;
  D25; T2): it is not verified or unique in Entra, so the sync and the
  sign-in link must not be weaker than the invite binding.
- **SM4 — The Entra id key.** For an Entra identity it is `oid`. For a
  password user not yet bound it is the reserved `sso.expectedOid`, when an
  admin set one. A `local:` id is never compared with a LiteLLM id. Reason:
  without it the sync would show a person added by hand a second time, as
  "Not signed in yet".
- **SM5 — A user added by hand, then SSO (the existing binding).** The bind
  transaction already moves the person's LiteLLM link to the Entra `oid`;
  the link step then finds a link and writes none. The pending link is
  removed when the identity already has another LiteLLM user (the claim is
  kept when the link is that same user); nothing is overwritten (amended
  2026-11-24, reason: the spec said a placeholder for another LiteLLM user
  stays, the code and T-SY6 remove it, so the sign-in never leaves a stale
  placeholder). When the binding refuses to merge
  (conflict), the separate Entra identity gets no automatic link to a
  LiteLLM user the `local:` identity already holds (`claimed`).
- **SM6 — "Not signed in yet", per mode.** Same label in both. *SSO mode:*
  the person appears at their first SSO sign-in with no step from an admin;
  the row offers **Invite** (unit INV2). *Password mode:* nobody signs in
  until an `internal-admin` adds them, so the row offers **Add user**: the
  existing Add user dialog with the email filled in (existing route and
  permission, nothing new), and the hint "Add them as a user to let them sign
  in". The link is made at their first password sign-in from
  `PENDING#{email}` (no LiteLLM call) or by the next sync run (superseded
  2026-11-27 by *Identity at creation*, unit UP2: in password mode the link
  is made when the user is added, or by the next sync run).
- **SM7 — Password mode has no Entra id**, so the sync and the links match
  by email only (SM3), and *Create and link* (renamed "Create LiteLLM user", 2026-11-25, unit UP1) stays allowed on OSS (unit LW1).
- **SM8 — Invites in password mode: unchanged.** A pending invite binds only
  at an SSO sign-in (`applySignInResolution`: in-tenant and a UPN). In
  password mode the path is **Add user**, then **Add to team**, or the next
  sync run places the person when exactly one team fits. **Invite** stays
  available with the hint "Joins at first SSO sign-in". Binding an invite on
  a password user's email would change the Joiner rule; the user decided
  against it (2026-11-18: "No, keep as today"). From 2026-12-01 (unit AP1)
  **Approve** works in password mode: by a password user's sign-in email, or
  without a sign-in (*Approve without a sign-in*). Nothing binds at a
  password sign-in.
- **SM9 — Controls per mode in the other units.** The Add user steps already
  follow the mode (`addUserStepsFor`: the password step only without SSO,
  `internal-admin` only; unit US1 keeps them). The user page shows how the
  person signs in; for a password user it also shows, read-only, the SSO
  reference (expected UPN, expected Entra id) and, once bound, "Signs in with
  SSO since <date>" (unit US2, T-US10). Password reset, disable
  and delete stay in Settings → Access → Password users (one place for the
  step-up) (still true for those actions; **Add user** has its own step-up
  return since 2026-11-27, unit UP2, *Recent authentication* — *The
  step-up returns to where it started*).

**Match keys per sign-in mode** (the user's description of the two modes,
2026-11-18; agent decisions SM3–SM5, 2026-11-18):
- **Email key.** For an Entra identity: the UPN (`preferred_username`),
  tenant-checked; never a guest UPN, never the `email` claim (as the Joiner,
  R2, and D25; T2). For a password user: the sign-in email.
- **Entra id key.** For an Entra identity: `oid`. For a password user not
  yet bound: the reserved `sso.expectedOid`, when set. A `local:` id is never
  compared.
- **Order at an Entra sign-in:** SSO binding (D25), then the Joiner, then the
  LiteLLM link. A link moved by the binding is kept and no second link is
  written; an identity the binding refused to merge gets no automatic link to
  a LiteLLM user the `local:` identity holds.
- **Password sign-in** makes the link from `PENDING#{email}`; it binds no
  invite (unchanged: an invite binds only at an SSO sign-in).

*Same person (user, 2026-11-18: "If the user from sso exists in litellm with
same email or id, it should be automatically linked because it is the same
user").* Match keys, in order: the **Entra id** (the LiteLLM user's `user_id`
or `sso_user_id` equals the identity's `oid`), then the **email** (the
LiteLLM `user_email`, trimmed and case-folded, equals the identity's email
key above, compared by the one function of the `match` mode in *LiteLLM user
links*; there is no second comparison). When the two keys point at different
people, nothing is linked (`ambiguous-identity`). An exact match is linked
by the on-demand Apply, by the scheduled run and at sign-in, with mode
`sync`, the matched key in the audit record, and actor `system` outside a
manual Apply. Still refused: a LiteLLM admin user or the service user
(LT18), a LiteLLM user claimed by someone else, an identity that already has
another link (never overwritten), two LiteLLM users or two identities
sharing a key. `sso_user_id` is compared server-side only: never returned,
logged or stored in clear. A reference with no email is stored only as a
hash in the placeholder key, `PENDING#sso:<sha256 hex of the trimmed,
lower-cased sso_user_id>`; the hash is never returned by the pending-links
route or shown in the panel; audit records name the row by its hashed key, and a
non-email row in "Not signed in yet" shows the LiteLLM user id (coordinator
ruling 2026-11-24, reason: S20 and T-SY1; the earlier `PENDING#{oid}` key
kept the reference in clear). This amends D27 and T-MI1 ("nothing is linked
automatically") by the user's decision; a manual link with different emails
still needs its written reason.

*Users.* For each LiteLLM user, in this order:

| Case | Outcome |
|---|---|
| Exactly one identity has the Entra id or the email key, and has no LiteLLM link | `link-existing`: the link is written with `mode: "sync"`, with its `LiteLLMUserClaim` and its `identity.litellm-link.set` record (the matched key, the run's `runId`), in one transaction |
| No identity has either key | `create-pending`: a `PendingLiteLLMLink` holding the claim, stored under `PENDING#{email}` or, when LiteLLM gives an Entra id, `PENDING#sso:<sha256 of the lower-cased id>` (amended 2026-11-24); the sync creates no sign-in |
| The identity already has this link, or a pending link exists | `already-linked`, `already-pending` |
| No valid email and no identity with the Entra id; two LiteLLM users share the key; two identities share a key, or the two keys point at different people | `skip`: `no-email`, `duplicate-email`, `ambiguous-identity` — no side is linked |
| `user_role` is not `internal_user` or `internal_user_viewer`; the service user (also by its id `svc-llm-usage-lens`) | `skip`: `privileged`, `service-user` (LT18). *Amended 2026-12-09 (user, LK-D1):* a `proxy_admin` or `proxy_admin_viewer` user whose email key matches exactly one identity is `link-existing`, like a person; with no email match (none, or the Entra id alone) it stays `skip: privileged` and never gets a pending link |
| The LiteLLM user is claimed by someone else; the identity has another LiteLLM user | `skip`: `claimed`, `identity-linked-elsewhere` — never overwritten |
| The caller's own identity (on demand) | `skip`: `own-identity` |

**Not signed in yet: search and state (unit UP2, 2026-11-27; user: "Add
search user in 'Not signed in yet'").** `GET /api/identities/pending-links`
takes `q` (2–100 characters, trimmed; `400` otherwise): a case-insensitive
substring over the row's email and LiteLLM user id, applied on the server
over the bounded list. The hashed key of a row with no email is never
searched or returned. Each row carries `hasPasswordUser` when a password
user exists for its email; the panel then shows "User added — setup
pending" instead of **Add user** (agent decision D-R4-9; reason: the
button stayed after the user was added).

**Why admins are skipped (the user's question, 2026-11-27).** The rule
above stands: a LiteLLM admin user or the service user is never linked,
by the sync or by hand (LT18), because a link shows that LiteLLM user's
spend and key metadata to the linked person and puts the user under the
team's resets. The dialog says so on the row (Design System — *Users,
round 4*). Changing the rule is the user's decision (plan Q-R4-3; default
keep). *Superseded 2026-12-09 by LK-D1 (user: "Allow same-email links
only"; *LiteLLM user links*): a `proxy_admin` or `proxy_admin_viewer`
user is linked to the identity with the same verified email, by the sync
or in `match` mode; the service user and every other case stay refused.
The link never puts the admin under resets: every reset path, including
the budget-reset approve route, refuses a privileged target (`409
PRIVILEGED_TARGET`, LT18).*

| Test | Proves |
|---|---|
| T-UP14 | The search: the bounds of `q`, the narrowed list, the empty state; a row with a password user shows "User added — setup pending" and no Add user |

The sync never grants a role, a lead or an admin scope, and never creates an
identity, a password user, a credential or a setup link.

*Pending LiteLLM links.* A pending link is a dashboard placeholder for a
person not signed in yet. It grants nothing and is never a bind key for
anything but the LiteLLM link. **Sign-in makes no LiteLLM call (user,
2026-11-18; S19; reason: sign-in must not depend on LiteLLM being up).** The
link at sign-in comes from the pending link the sync wrote, read from
DynamoDB: sign-in looks up `PENDING#{email key}` and `PENDING#sso:<sha256 of the lower-cased oid>`. A
person who signs in before the sync has seen them is linked by the next run.
There is no approved or unapproved state. At the person's first Entra
sign-in the link is bound in the order above, under the Joiner rule's own
conditions: the tenant is the configured one and the lower-cased UPN equals
the key (or the key is the `oid`); a guest UPN is never bound; the `email`
claim is never a bind key. At a password sign-in the link is made from
`PENDING#{email}`. The bind is one transaction — the link, the claim moved
to the `oid` (or kept for a password user's identity), the pending item
deleted, one `identity.litellm-link.set` record with actor `system` and
`mode: "sync"`. If the identity already has another LiteLLM user, the pending
link is removed and nothing is overwritten. A sign-in never fails because of
a pending link. `internal-admin` and `internal-org-admin` may remove one by
hand. A pending link not bound after 30 days is stale and the access review
lists it. Known limit: where a person's UPN differs from their LiteLLM
email, the link stays pending and is made by hand.

*Links are never removed by the sync (user, 2026-11-18: spend and usage are
kept for audit).* A linked LiteLLM user that is gone from LiteLLM keeps its
link record and is shown as "Not in LiteLLM".

*Clean-up of dashboard placeholders.* A pending link the sync wrote is
removed only after a direct `getUser` confirms that the LiteLLM user is
gone, has another email or became privileged. If a run would remove more than
20 pending links, or more than 10 % of them, it removes none and reports
`removal-guard` (agent decision, 2026-11-18, review change V2: a LiteLLM
fault must not remove people in bulk). The removal writes one
`identity.litellm-pending.remove` record. People removed from LiteLLM who
already have a link or a membership are reported as drift and left alone;
removing them is out of scope (`docs/future-improvements.md`).

*Teams.* A person is a candidate for an app team when the team has a team
link, is in the team directory, its LiteLLM team exists, and the person is in
that team's `members_with_roles` and is linked or pending. A person has at
most one member team, so: no affiliation and exactly one candidate team →
member (`affiliation.add`; a pending affiliation for a pending person); two
or more candidates → none (`multiple-teams`); an affiliation elsewhere → not
moved (`other-team`); an SSO-sourced affiliation is never touched; the
caller is never added. A LiteLLM team `admin` becomes a member, never a lead.
The sync never removes or moves a membership; a member of the app team who is
not in the LiteLLM team is reported as drift. The result names the people the
sync did not place (`multiple-teams`, `other-team`, no linked team), for an
admin to place by hand (unit INV2; S14, S15).

*Scheduled run (user, 2026-11-18: "Yes, place them"; S17).* It does what an
on-demand Apply does, with actor `system`: it adds "Not signed in yet"
people, links exact matches, places a person when exactly one team fits, and
cleans up placeholders. The membership limits hold: two or more teams place
nobody, nobody is moved, nobody becomes a lead, an SSO-sourced membership is
never touched. There is no `placeTeams` option: one code path (T-SY12). The
schedule exists only when the deploy input `litellmUserSyncSchedule` is set
(no default; user, 2026-11-18, Q3); the job, its deadline, the scheduler role
and the alarms are in the Platform spec (*Inputs*, *Scheduled job — LiteLLM
user sync*, *Scheduler role*, *Operations*). The job calls the function with
actor `system`, trigger `schedule` and mode `apply` and nothing else, and
never writes to LiteLLM.

*Preview and apply.* The GET returns the plan and a `planHash`; the POST
takes `{ planHash }`, recomputes the plan and applies it only when the hash
is equal, else `409 PLAN_CHANGED` with nothing written. One run at a time: a
lease item (5 minutes), taken with a conditional write, renewed before each
batch of writes with a condition on the run's own id, and released with a
conditional delete; a run that has lost its lease stops. A second apply gets
`409 SYNC_RUNNING`. Bounds on demand: 80 `/user/list` pages, 2,000
identities, 5 concurrent LiteLLM reads, 500 changes per apply (the response
carries `remaining`). **A truncated plan is never applied** (agent decision,
2026-11-18, review change V1: an incomplete read cannot see a shared email
or a removed user): the plan is returned marked `truncated`, and the POST
returns `409 PLAN_TRUNCATED`. The scheduled run reads up to 400 pages
(Platform spec). A refused single change is a result row; a DynamoDB or
LiteLLM failure stops the run and writes no summary.

*Records.* One audit record per change (`identity.litellm-link.set`,
`identity.litellm-pending.set`, `identity.litellm-pending.remove`,
`affiliation.add`) and one `litellm.user.sync` summary with the counts, the
trigger (`manual` or `schedule`), `truncated`, the plan hash and, when the
run did nothing, `skipped` (`disabled` or `locked`). Each change's record and
the summary carry the run's `runId` (review change V5), so an admin can list
and undo by hand what one run did. Logs and metrics carry ids and counts,
never an email (review change V7; Rule 50.6 covers secrets, this covers
personal data).

*Storage.* A pending link is a `PendingLiteLLMLink` and the lease is
`LITELLM#USERSYNC` / `LOCK` (*Data model additions*; LiteLLM spec — *Data
model additions*). The sync writes only under `PENDING#*`, `IDENT#*`,
`LITELLM#*` and `LITELLMUSER#*`, which the task role's write keys already
list.

*Tests (T-SY1–T-SY12, T-SM1–T-SM4; source: this section, implementation-phases — SYNC1 and SYNC2, plan 2026-11-18 §6 and revision 2; threat rows T-SY1–T-SY12).* T-SY10 has no
threat row: it is the records and logs rule above. T-SM5 (INV2) and T-US10
(US2) belong to those units.

| Test | Proves |
|---|---|
| T-SY1 | Match keys and refusals (one-to-one). The Entra id key is tried first, then the email: a different case links; a prefix, a suffix, another domain and a display-name match do not; the two keys pointing at different people link nothing (`ambiguous-identity`); `duplicate-email` and `ambiguous-identity` skip both sides; `proxy_admin`, `proxy_admin_viewer`, an unknown role and the service user are `skip` with no link, no pending link and no claim (*amended 2026-12-09, LK-D1:* a `proxy_admin` or `proxy_admin_viewer` with an exact email match links; without one it is still `skip`); a claimed LiteLLM user is `claimed` and an identity with another link is `identity-linked-elsewhere`, neither overwritten; the audit record carries mode `sync` and the matched key; `sso_user_id` is never returned, logged or stored in clear; `link-existing` uses the one match function of *LiteLLM user links* |
| T-SY2 | No privilege: no role grant, no admin scope and no lead for a LiteLLM team `admin` (a member); a structure test: the sync modules import no role-grant, admin-scope or password-user write |
| T-SY3 | Teams: an unlinked team, a missing LiteLLM team and an app team unknown to the directory → no membership; two candidate teams → `multiple-teams`; an affiliation elsewhere → `other-team`, not moved; an SSO-sourced affiliation untouched; nothing is ever removed; the people not placed are named in the result |
| T-SY4 | The caller's own identity is `own-identity` for the link and for the membership |
| T-SY5 | A stale or repeated apply: another `planHash` → `409 PLAN_CHANGED`, nothing written; the lease held → `409 SYNC_RUNNING`; two applies at once → one wins; the lease is renewed before each batch and a run that lost it stops |
| T-SY6 | A pending link binds only to its owner: binds on the UPN rule and on the `oid`; not for a guest UPN, another tenant or a matching `email` claim alone; both placeholder keys (`PENDING#{email}`, `PENDING#sso:<sha256>`); no LiteLLM call at sign-in; an identity with another link keeps it and the pending link is removed (never overwritten); a password sign-in links from `PENDING#{email}`; a pending link is removed only after `getUser` confirms (gone, other email, privileged); a pending link not bound after 30 days is stale in the access review |
| T-SY7 | Bounds: three pages are read; page 81 is not, and `truncated` is true; the POST of a truncated plan is `409 PLAN_TRUNCATED` with nothing written; LiteLLM unavailable → an error and no write, no summary; 21 removals (or more than 10 % of the pending links) → none removed and `removal-guard` |
| T-SY8 (SYNC2) | CDK: the schedule and its `RunTask` target, retry policy of 2 attempts and 1 hour, the role's two statements and nothing else, `iam:PassRole` limited to the two roles and `ecs-tasks`, the trust condition, no schedule when the input is absent or `off`, the rule and the missing-run alarm on the topic. Job, unit: toggle off → skip, exit 0; lease held → skip, exit 0; a failure or the 10-minute deadline → non-zero; a truncated plan → non-zero. Job, integration: the bundled entry runs against DynamoDB Local and the fake LiteLLM |
| T-SY9 | Who may call: lead, user and auditor `403` on the sync routes (the POST before parsing, one `denied` record `litellm.user.sync`); the auditor reads the pending list only; `401`; `no-store`; LiteLLM not configured → `200`, `configured: false`, no LiteLLM call (LiteLLM spec LD37) |
| T-SY10 | Records and logs: one audit record per change and one summary with the counts, trigger, `truncated` and plan hash; the same `runId` on every record of a run; no email in any log line or metric (a test on the logger calls) |
| T-SY11 | Read only: a structure test on the imports (only `searchUsers`, `getTeam` and `getUser` come from the gateway; the scheduled job adds none); the fake LiteLLM records zero write calls in every sync test |
| T-SY12 | The schedule places no more freely than Apply: the S4 cases with actor `system` and trigger `schedule` (exactly one team → placed; two or more → nobody; never moved; never a lead; an SSO-sourced membership untouched); the job calls the one function with no extra option |
| T-SM1 | An Entra identity matches by `oid` and by UPN; the `email` claim and a guest UPN never match |
| T-SM2 | A password user matches by sign-in email and by a reserved `expectedOid`; a `local:` id is never compared |
| T-SM3 | Entra sign-in order: bind, invite, link. A moved link is kept and no second link is written; a bind conflict gets no automatic link |
| T-SM4 | A password sign-in makes the link from `PENDING#{email}` with no LiteLLM call |
| UI (no id) | Component and mocked e2e per Design System — *Sync from LiteLLM*: the action is absent for a lead and with the toggle off; the dialog shows counts, skips, drift and the unplaced people; **Continue** appears with `remaining`; **Apply** is disabled for a truncated plan; the three `409` states; axe at 375 with the dialog open |

**Created app teams (management improvements D5, D6, 2026-11-17; unit M2).**
`POST /api/teams` creates an `AppTeam` (*Data model additions*):
`internal-admin` and `internal-org-admin` only (user, Q2), everyone else
`403 FORBIDDEN` before parsing (one `denied` record); body `{ name,
departmentId }` *(or `{ name, departmentName }` from unit DP1, 2026-12-02: see *Name a new department*)*, the name 1–80 characters after trimming, unique
case-insensitively among created teams (an `AppTeamNameClaim` in the same
transaction) and among the registry's team names (`409 CONFLICT`); the
department must exist in the account registry (`400`) *(superseded 2026-12-02 by unit DP1, DP-D5: a `departmentId` must exist in the account registry or among the created teams, or the body names a new department with `departmentName`)*. **The clash is
refused both ways (agent decision, 2026-11-17, M0 review round 1):**
`POST /api/accounts` and `PATCH /api/accounts/[id]` also refuse a
`teamName` that equals a created team's name case-insensitively after
trimming (`409 CONFLICT`, no write; the account routes read the
`AppTeamNameClaim`). A registry account that keeps its `teamId` and its
current `teamName` is not refused. Reason: otherwise a later account could
take a created team's name and two teams would show the same name in
every picker (T-MI3). The id is generated
on the server, `appteam-<uuid v4>`, never taken from the body, and the
registry refuses a `teamId` with the reserved `appteam-` prefix (Data Model
— *AccountMeta*), so it can never equal a registry team. The create and its
`appteam.create` audit record are one transaction; the route revalidates
the team-list tags. A created team appears in `GET /api/access/org-units`,
can take members, admin scopes, visibility and a LiteLLM team link, and is
covered by a department scope through its stored `departmentId` (live, not
per day: it has no rollups). ~~Create only: rename and delete are in
`docs/future-improvements.md`.~~ *Superseded 2026-11-25 (unit TP1): name and
department are editable, below; ~~delete stays in `docs/future-improvements.md`~~ (superseded 2026-11-27: delete is *Delete a created team*, unit TD1).*

### Name a new department (unit DP1, 2026-12-02)

**Created app teams — add (unit DP1).**

- **DP-D5 — who may name a new department (user, 2026-12-02, Q-DP-1:
  "Yes").** `internal-admin` and `internal-org-admin`: the roles that may
  create and edit a team may also name a new department in the same
  request. Before this unit a department could be made only through Add
  account, which is `internal-admin` only; this is the one widening of
  the unit, and it is the user's decision. The routes' own role check
  (`matrixWrite`, `403` before parsing) is the whole gate; there is no
  second check on the body. Add account stays `internal-admin` only.
- **DP-D6 — audit.** The `appteam.create` or `appteam.update` record
  carries `departmentCreated: true` when a new id was made, with the id and
  the name.
- **Unchanged:** who may create or edit a team; the name-collision rules;
  delete; a lead's scope.

**Threats.**

- **T-DP-T1** a new department takes the id of a vanished one and the old
  lead, visibility entry or group mapping applies to it → DP-D3.
- **T-DP-T2** a lead, a member or an auditor makes a department through
  the body → the routes' role check refuses before parsing (DP-D5); the
  shared route-contract suite already proves it for both routes.
- **T-DP-T3** a name that differs only in case or spaces makes a second
  department → DP-D2.

**Tests (DP1).**

- **T-DP1** `POST /api/teams` with a new `departmentName` as
  `internal-admin`: `201`, the team holds a `dept-<slug>` id and the name
  as typed (the department is new); org-units then lists the department.
- **T-DP2** the same name with other case, outer spaces, collapsed inner
  spaces or another Unicode form: the existing id is used and the team
  stores the department's existing name, not the typed one; no second
  department (T-DP-T3). One row per class.
- **T-DP3** `departmentId` and `departmentName` together, or neither:
  `400`, nothing written.
- **T-DP4** `departmentName` as `internal-org-admin`: `201`, the same
  result as for `internal-admin`. As a lead in scope, with a valid body
  that names a new department: `403`, nothing written, no department in
  org-units afterwards (T-DP-T2).
- **T-DP5** `PATCH /api/teams/[id]` with a new `departmentName`, as each
  of the two roles: the team moves, the version rule holds.
- **T-DP6** `departmentIdFor`: a reserved id is skipped (`-2`); an id used
  by an account or a created team is skipped; a name of only symbols is `400 BAD_REQUEST` ("Department name must contain a letter or digit"; the code corrected from `VALIDATION_ERROR`, which the API does not have, 2026-12-02) and writes nothing; no fallback id.
- **T-DP7** T-DP-T1 end to end: a department scope on `dept-x`, no
  account and no team in it; a new department "X" gets another id and the
  scope holder cannot read or manage it.
- **T-DP8** `POST /api/accounts` with the name of a created team's
  department: the account takes that department's id.
- **T-DP9** the audit record carries `departmentCreated`, the id and the
  name; no record field holds anything else new.
- **T-DP10** `TeamCreateDialog` and `TeamDetailsPanel`: the **New
  department…** choice shows one **Department name** field, for both
  roles; with no department at all the name field shows at once.
- **T-DP11** e2e (`team-create.spec.ts`): an admin makes a team in a new
  department and the team list shows both.

### Edit a created team (unit TP1, 2026-11-25)

The user, 2026-11-25: "add an edit button to configurate the team (current
information)". `PATCH /api/teams/[id]` changes the **name** and the
**department** of a team created in the app (D5). Roles: `internal-admin`
and `internal-org-admin`, the roles that create a team (D6; D-R3-14, agent
decision, 2026-11-25, by that precedent; confirmed by the user, 2026-11-25, Q-R3-2: both fields, `internal-admin` and `internal-org-admin`, leads may not).
`403` before input parsing for everyone else, with one `denied` audit
record. The body carries the `version` the caller was shown; a stale one is
`409`. A name another team has is refused with the creation route's error.
A team that comes from an AWS account is `400` ("Edited in Settings → AWS
accounts"): its name and department are the account registry's. An unknown
team, and one outside the caller's scope, are the same `404`.

The form is no longer a dialog (superseded 2026-11-27 by *Team page, round 4*, unit TM2, Design System: it is the Details panel of the Edit page); the route and its rules are unchanged.

Moving a team to another department changes which department lead has it
in scope from the next request (scopes are read per request, never cached).
The write records `appteam.update` (who, when, the old and the new name and
department) and refreshes the cached team directory.

*Agent decision (2026-11-26, unit TP1, review r1 Q-W3; Rule 60.10):* once a team can move, its department is authorization data. Every scope decision about a created team (the Team page read, the team-scoped writes) reads the team's department per request, uncached; the cached team directory serves display only (names, pickers, lists). Reason: other server instances would otherwise keep the old department's lead in scope until the cache expires.

Threats: T-items for a write route as for team creation — elevation by a
lead or an auditor (the role check before parsing; T-TP2), a lost update
(the version; T-TP3), and a stale name after the change (the cache refresh;
T-TP4).

### Delete a created team (unit TD1, 2026-11-27)

The user, 2026-11-27: "delete app teams"; who may delete and the rule for
members are the user's answer to Q-R4-2 (2026-11-27): `internal-admin` and
`internal-org-admin`; only an empty team.

- **Route.** `DELETE /api/teams/[id]`, body `{ version }`.
  `internal-admin` or `internal-org-admin` (`matrixWrite`), `403` before
  parsing with one `denied` record; registered in `test/route-registry.ts`.
  No step-up (agent decision, 2026-11-27; reason: as create and edit).
- **Created teams only.** A team from the configuration file or from an
  Entra group answers as the edit route does for such a team.
- **Only an empty team.** A team with a member, a pending invite, a team
  admin or a LiteLLM team link answers `409 TEAM_NOT_EMPTY`; the message
  names what is left ("2 members, 1 pending invite"). Reason: nobody loses
  their team or their admin scope silently.
- **One transaction** removes the team item, its name reservation and its
  visibility settings, on the team's `version` (`409` when stale), with the
  audit record `appteam.delete` (`before`: name, department). The name is
  free again. Past audit records keep the team id. *Agent decision
  (2026-12-01, unit TD1):* the action is `appteam.delete`, not the
  `team.delete` of the plan; reason: the created-team actions are
  `appteam.create` and `appteam.update` in the shared action list, and the
  three name one entity.
- **No orphan.** ~~A member, invite, admin or link write that runs while the
  team is being deleted either lands before the emptiness check and blocks
  the delete, or is refused; it never ends on a deleted team.~~ *Restated
  2026-12-01 (unit TD1, review round 1, coordinator ruling B2), as
  enforced:* every write that adds a member, an invite, a team admin, a
  LiteLLM team link or a group mapping to a created team, including the
  memberships and team scopes written at sign-in, carries a condition on the
  team item in its own transaction: the team must exist and must not be
  marked `deleting`. A write during the delete is therefore refused (sign-in
  re-plans from fresh reads and completes without that team). A write
  committed just before the mark is seen by the emptiness check through the
  indexes, or, while they lag, through the 10-second settle window below;
  index lag beyond that window is a residual risk (*Residual risks*).
- **Behaviours of the guard (2026-12-01, unit TD1, review round 1, B4).**
  Every add writes the team item, so two adds to one team at the same moment
  can collide in DynamoDB. ~~Every audited write (`commitAudited`, which the
  add paths use) retries once on such a transaction conflict (never on a
  failed condition) and answers `409 CONFLICT` only if the retry collides
  too.~~ *Superseded 2026-12-01 (unit TD1, review round 2, coordinator
  ruling):* the retry is **opt-in** (`commitAudited` option
  `retryOnConflict`) and only the add paths use it (member add, the
  destination of a move, invite create and accept, team-admin grant, team
  link write, group-mapping create); the sign-in sync commit is not a `commitAudited` call and keeps its own single re-plan and resend, after a consistent read of each team item; every other
  audited write keeps its single send. For every `commitAudited` call, opted in or
  not, a cancellation with mixed reasons (a failed condition and a conflict)
  answers the failed condition's own code rather than `409 CONFLICT`
  (2026-12-01, TD1 review round 3; both are 4xx). The write is sent again once only when
  every cancellation reason is `TransactionConflict` or `None`; when any
  reason is a failed condition it is not resent and answers that condition's
  own code. A second collision answers `409 CONFLICT`. A sign-in skips a created team that is missing or marked `deleting`
  (the invite stays pending) and completes; when a delete lands again before
  its one re-plan commits, the sign-in fails closed as any failed
  synchronisation does (no session, nothing written) and the person signs in
  again (2026-12-01, review round 2). If the
  process stops between the mark and the delete, the team keeps its
  `deleting` mark and adds to it answer `404` until an admin retries
  **Delete team** with the same version, which either deletes the empty team
  or clears the mark and answers what is left.
  *Agent decisions (2026-12-01, unit TD1):* (1) an Entra group mapping
  whose target is the team also blocks the delete ("1 group mapping"), and
  a mapping write for a created team is refused while it is being deleted or
  after; reason: sign-in sync writes memberships from mappings, so a mapping
  left on a deleted team would recreate an orphan at the next sign-in.
  (2) Every write that adds to a created team stamps the team item
  (`lastAddedAt`); an otherwise empty team that was added to in the last 10
  seconds answers `409 CONFLICT` ("The team changed a moment ago. Try
  again."); reason: the emptiness check reads global secondary indexes,
  which DynamoDB updates asynchronously, so a write committed just before
  the delete's mark could be missed without this settle window.
- Nothing is written to LiteLLM. The department is authorization data and
  is read per request, as for the edit.

| Test | Proves |
|---|---|
| T-TD1 | The role table (`403` before parsing, one `denied` record); in the route registry; a team not created in the app is refused as the edit route refuses it; a stale version is `409` |
| T-TD2 | `409 TEAM_NOT_EMPTY` for each of a member, an invite, a team admin and a LiteLLM link; an empty team goes with its name reservation and visibility; the name is free again; `appteam.delete` audited; no LiteLLM call |
| T-TD3 | A member, invite, admin, link or group-mapping write that races the delete never leaves an item on a deleted team; a team added to in the last 10 seconds is `409 CONFLICT`; a group mapping on the team blocks the delete |
| T-TD4 | The Delete panel: shown to the two roles on a created team; the dialog lists what blocks; after a delete the team list shows no such team |

**Usage-identity mapping rules (D27, amended 2026-11-14, user).** Some
Bedrock callers sign in with a session name that is not an email — for
example the identity ARN
`arn:aws:sts::000000000000:assumed-role/AWSReservedSSO_<set>_<id>/jane-sso`
is not an email, so `byUser` keeps it as the raw non-person key (the whole
value, *Canonical usage identity*), while the person's
dashboard and LiteLLM identity is `jane@company.com`. An `internal-admin`
defines **mapping rules** in Settings: a pattern with one `{name}`
placeholder over the **session name** — the substring after the last `/`
or `:` of the key, here `jane-sso` (amended 2026-11-15, D35) — (e.g.
`{name}-sso`) and a template for the
email (e.g. `{name}@company.com`). Rules are stored in one
`GOVERNANCE`/`IDENTITY_MAP_RULES` item (versioned, audited; no new key
prefix). The Identity links section then **suggests** a link for each
non-person usage key that a rule maps to an existing identity's email; the
admin confirms each suggestion (or confirms all for one rule), and the
confirmed key is stored as an exact `alias` with its `UsageKeyClaim` —
matching stays exact and never fuzzy (case-insensitive since fix AK1, *Canonical usage identity*), and uniqueness still applies
(`409`). The same email resolves the LiteLLM user (`litellmUserId`,
LiteLLM spec — *Identity mapping and members*). Rules never grant access
and never map to a person automatically.

**Canonical usage identity.** One function in `packages/shared` (dashboard
on read now; collector in Phase 6): take the substring after the **last** `/`
or `:` of CloudTrail `userIdentity.arn`/`principalId`, trim, lower-case,
accept only a syntactically valid email; otherwise keep the raw key — the
whole original value, not the substring — with `kind: "non-person"`
(D35); a confirmed D27 alias is that raw key. Example: `…:assumed-role/AWSReservedSSO_X_Y/Jane.Doe@Company.com`
and `AROAEXAMPLE:jane.doe@company.com` → `jane.doe@company.com`. A usage key
belongs to a person when it equals their canonical email or is in their
`usageIdentities[]`/`aliases[]`; never fuzzy. *Fix AK1 (agent decision,
2026-12-12, Rule 00.3; the user chose the fix on 2026-12-12):* the
comparison ignores case. Stored usage identities and aliases are lower-cased
on write (`PUT /api/identities/[oid]/links`, and their `UsageKeyClaim`
keys), so every place that matches a rollup's `byUser` key against them
(My usage, the combined person figure, the `own` policy check (which also
matches the canonical identity since fix AK2, below); the D27
suggestions already lower-case their keys in `suggestIdentityLinks`)
lower-cases the rollup key first. The
rollup key itself stays raw (D35); only the comparison changes. Reason: an
IAM Identity Center ARN always carries capitals
(`AWSReservedSSO_<PermissionSet>_…`), so an exact-case match made every ARN
alias count as `$0`. Residual: two non-person keys that differ only in case
are treated as one when a person aliases either; Identity Center user names
are unique regardless of case, so this affects only hand-chosen session
names on other roles.
*Fix AK2 (agent decision, 2026-12-14, Rule 00.3; the user chose the fix on
2026-12-14):* the `own` policy check (`can(scope, "read", { kind: "user-row" })`
in `lib/auth/policy.ts`, used by `redactUsers` on Users, Team, Department
and Ranking) matches a rollup's raw `byUser` key **or** its canonical usage
identity (the function above) against the caller's key set. Before AK2 it
matched only the raw key, so a caller limited to `own` never saw their own
row when the raw key was an ARN whose session name is their email
(`…/AWSReservedSSO_X_Y/Jane.Doe@Company.com`), although My usage and the
combined person figure already count that key as theirs. The check errs
the same way as those two views and no further: it adds no key a person
does not already own by this definition, it never matches a non-person key
by substring, and the stored key, the DynamoDB keys and the shared schemas
are unchanged. Residual, as for My usage: a caller who sets an assumed-role
session name to someone else's email is attributed to that person; the
person then sees that row too, which shows them nothing they are not
already charged with.

**Access review** (quarterly; `internal-admin`, `internal-auditor`): CSV of
every identity with global roles and sources, member team and admin scopes
with sources, `lastSignInAt`, aliases, the LiteLLM link and flags
(ambiguous, overage, stale, Entra role removed while an in-app grant
remains). From unit SYNC1 (2026-11-18) it also lists the pending LiteLLM
links (*LiteLLM user sync*), with one not bound after 30 days flagged stale
(`pending-stale.ts`). The export is audited.

## Enforcement

1. **One policy module** in `lib/auth/`: pure `resolveScope(...)` and
   `can(scope, action, resource)`, called by every Route Handler and Server
   Component after the session check and before returning data. Hiding in
   the UI is never the control (Rule 10). *(Client side: the browser query
   cache belongs to one identity, Design System — FU1-D1, 2026-12-09.)*
   **Effective global roles** are the token claims ∪ the stored
   `ROLEGRANT` items, for every caller, read per request and never cached,
   so a revoked grant takes effect on the next request. *Fix, 2026-11-18
   (unit M3, coordinator ruling; found by the M3 `mayLink` test):*
   `loadAuthorization` skipped the grant read when the claim was already a
   global reader, so an auditor claim lost a stored `internal-org-admin`
   grant; it now always reads the grants. Nothing else changes: the legacy
   `Admin` alias stays gated outside `APP_ENV=prod`, and group mappings
   never grant global roles.
2. **Status codes.** Out-of-scope and nonexistent details return `404` with
   an **identical body**. An unauthorised write returns `403` before input
   parsing. Lists contain only in-scope rows. *Named for the team page
   (unit TM1, 2026-11-23; Design System — *Management pages*, List, then
   the team):* `/dashboard/manage/team/[teamId]` is `404` with the
   missing-team body for a team outside the caller's scope (a lead: neither
   one of its team scopes nor in one of its department scopes) and for an
   unknown id; the list at `/dashboard/manage/team` holds only in-scope
   teams, and the `?team=` redirect lands on the same `404`. The team
   page's pending and stale lists use the optional `teamId` query of
   `GET /api/access/pending` and `GET /api/access/stale`, which narrows the
   already scoped rows and never widens them (TM1 review, Q-B3).
3. **Aggregates after filtering.** Every total, "% of Total", count, top-N,
   most-used model, trend and comparison uses only in-scope rollups and
   attribution; nothing out of scope is inferable from the difference of two
   visible numbers.
4. **Caching cannot leak.** `unstable_cache` stays scope-independent (raw
   rollups per UTC day); filtering runs after the read, outside the cache.
   **Authorization data is never cached** (roles, grants, affiliations,
   scopes, mappings, visibility, links, the approval), so changes apply on
   the next request on every task with no `revalidateTag`; no cross-task
   invalidation is relied on. The cached account list is not authorization
   data, but it places accounts in teams and departments, so a moved account
   stays visible to its old team's Lead on the other task for up to 1 hour
   (Data Model — *Access Patterns*, PERF-1 residual risk; 2026-11-17). The
   cached created-team list (tag `app-teams`) carries the same residual
   risk: a created team's name or department seen on another task can be up
   to 1 hour stale (organisation data only; M2, 2026-11-18).
   Every Route Handler response under `/api/*`
   sets `Cache-Control: private, no-store` (delivered 2026-11-11 with the
   security-review fixes, ahead of R3). Auth.js's own handler sets its own
   headers. The proxy answers a logged-out `/api/*` request with the same
   no-store JSON `401` `UNAUTHORIZED` as the route handlers (one shared
   helper; amended 2026-11-15) and redirects only pages to sign-in; its
   matcher skips exactly `/api/auth`, `/api/auth/*` and `/api/health`. That
   redirect and the framework's `404`/`405` for an unknown path or method
   carry no data.
5. **Exports and search are scoped:** CSV, command menu, search, and links.
6. **Writes.** Zod-validated; a body `teamId`/`departmentId` must equal the
   path (`400`). Optimistic concurrency via a `version` attribute and a
   conditional write (`409`). Same-origin check: every write request
   (`POST`/`PUT`/`PATCH`/`DELETE`) must carry an `Origin` header whose host
   equals the request `Host`; a missing or different `Origin` returns `403`
   `FORBIDDEN`, after the session (`401`) and permission (`403`) checks and
   before input parsing. A write body must be `Content-Type:
   application/json`, else `400`. Both were delivered 2026-11-11 with the
   security-review fixes, ahead of R4 (user direction); Auth.js's own
   handler keeps its CSRF token instead. `write-routes.integration.test.ts` enumerates every write route
   with its required permission. A route that needs recent authentication
   checks it next, after the same-origin check and before input parsing
   (*Recent authentication*). **No rate limiting** of dashboard routes
   (internal, VPN-only; request/token limits are LiteLLM's), except the
   master-user lockout.
7. **Observability.** Policy denials (403/404) are a span event with no
   personal data now and a counter when OTel metrics land (the app has no
   metric emitter yet; amended 2026-11-15); tokens, claims and session contents are never logged. Write
   denials additionally produce a `denied` audit record (*Audit log*, D17).
8. **Last-admin invariants are atomic (D32).** Revoking an in-app
   `internal-admin` grant, and disabling or deleting a password user who
   holds `internal-admin` while Entra is not configured, is one
   `TransactWriteItems`: the change, its audit record, and a
   `ConditionCheck` that **another** enabled admin still exists. The other
   admin is picked from a read of the candidates and the check names its
   items: for a revoke, another identity's `ROLEGRANT#internal-admin` item
   exists; for a disable or delete, another password user's `LOCALUSER`
   item is `enabled` and that user's `ROLEGRANT#internal-admin` item exists
   (the master user is not counted). The same holds for a revoke: only an
   **enabled** holder counts, so a disabled password user's grant never
   satisfies the check (amended 2026-11-15). Two concurrent removals of the last two
   admins each check an item the other changes, so the transactions conflict
   or the second one's condition fails: at least one returns `409`
   `CONFLICT` and writes no `success` record. No candidate → `409` without a
   write. A read-then-write check alone is not enough (TOCTOU, T33).

## Recent authentication

Amended 2026-11-15 (D28; open questions resolved by D33). A write marked
**re-auth** in *API routes (additions)* needs a sign-in within the last
**15 minutes** (`REAUTH_MAX_AGE_SECONDS = 900`). The list is the global-role
writes and the credential- and sign-in-affecting admin writes (D33):

| Route | Settings section (step-up return) |
|---|---|
| `POST /api/role-grants`, `DELETE /api/role-grants/[oid]/[role]` | `#role-grants` |
| `POST /api/password-users`, `DELETE /api/password-users/[email]`, `POST /api/password-users/[email]/reset`, `PUT /api/governance/password-sign-in` | `#password-users` |

Not re-auth: group mappings (they never grant a global role), memberships,
admin scopes, visibility, identity links and mapping rules, password-user
`PATCH` (enable or disable, and the name edit of unit US2, 2026-11-24), the per-user
approval, and the own password change (it already requires the current
password).

- **What is measured.** `authTime` (Unix seconds) is when the person last
  proved a credential: for Entra, the verified ID token's `auth_time` claim
  (an optional claim the app registration must emit; auth guide); for the
  master user, password users, `password-setup` and the dev login, the time
  the `jwt` callback runs for that sign-in (the `authorize()` check has just
  passed). It is not `signedInAt`, `iat` or the callback time of an Entra
  sign-in: Entra can satisfy a sign-in from an existing SSO session, and only
  `auth_time` tells the two apart.
- **Where it lives.** A JWT field set **only** in the `jwt` callback branch
  that has `account` (a sign-in), never from an `update` payload, a request
  parameter or a cookie, and copied read-only to `session.user.authTime`.
  An Entra token without a valid integer `auth_time` gets no `authTime`: the
  session is still issued, but every re-auth write needs a step-up. The
  session token schema keeps it optional, so sessions issued before this
  change stay valid.
- **The check.** A pure `hasRecentAuth(authTime, nowSeconds)` in
  `lib/auth/recent-auth.ts` is true only for a finite number with
  `now − 900 ≤ authTime ≤ now + 60` (the session clock-skew allowance).
  `withRoute(..., { requireAdmin: true, requireRecentAuth: true })` applies
  it after the session (`401`), the role (`403 FORBIDDEN`) and the
  same-origin (`403 FORBIDDEN`) checks and before input parsing or any
  DynamoDB call, returning `403` with `{ error: { code: "REAUTH_REQUIRED",
  message: "Re-authentication required" } }` — `403`, not `401`, because
  the session stays valid and the client must not treat it as signed out.
  The body is the same for every target, so it reveals nothing about one.
  Reads are never gated.
- **Audit.** `REAUTH_REQUIRED` is not an authorization refusal (the caller
  holds the permission), so it writes **no** `denied` record (D17; kept by
  D33: a challenge is not a refusal, and recording each would only add
  alarm noise); it adds a `reauth.required` span event (no personal data) now and an
  id-free `ReauthRequired` counter when OTel metrics land (the app has no
  metric emitter yet; amended 2026-11-15). The step-up is an ordinary
  sign-in and is audited as one (`auth.signin.success`, D18; failures and
  lockouts as today).
- **Step-up.** A step-up is a full sign-in through the existing providers
  (no provider bypass, no new Route Handler): it replaces the session,
  re-runs sign-in synchronisation, and restarts the session cap (accepted,
  D33: a new authentication issues a new session with its own cap). Server
  Actions in `apps/dashboard/app/dashboard/settings/step-up-actions.ts`
  (`stepUpWithEntra`, the password step-up and the dev-login step-up), each
  refusing a caller with no session or of another `authMethod` (a
  session-and-method guard; amended 2026-11-15):
  - **Entra:** `signIn("microsoft-entra-id", { redirectTo }, { prompt:
    "login", max_age: "900" })` — Auth.js v5 passes the third argument as
    authorization parameters. Only the step-up sends them; the ordinary
    sign-in keeps SSO. The request parameters are not trusted (they pass
    through a query string): the server check reads only `auth_time`.
  - **Password users and the master user:** the person re-enters the
    password alone (D38, 2026-11-27; previously plus TOTP when enrolled). The action takes the identifier from the
    session (the session email; `AUTH_MASTER_USERNAME`), never from the
    form, so a step-up cannot switch identity, and calls the `password` or
    master provider — lockout, generic errors and timing-equal paths apply
    unchanged. A failed step-up returns one generic
    error to the form and leaves the current session as it was.
  - **Dev login:** choosing the dev login again (its own path; the dialog
    never shows the password form to a dev-login session).
  - `redirectTo` is the Settings section that started the step-up, chosen
    from a fixed allowlist of exactly two values (extended 2026-11-27 by
    *The step-up returns to where it started*, unit UP2, with the section
    `users`):
    `/dashboard/settings/access/roles#role-grants` and
    `/dashboard/settings/access/sign-in#password-users` (the table above;
    D33). The action takes a section key (`role-grants` | `password-users` | `users`, the last from unit UP2, 2026-11-30),
    never a URL; any other value is refused. There is no return-URL
    parameter. The Settings split (2026-11-16, Design System — *Settings
    Page*) moved the sections onto tab routes, so the allowlist URLs changed
    from the earlier `/dashboard/settings#role-grants` and
    `/dashboard/settings#password-users`; the section keys are unchanged.
    The fragment is best-effort (D33a): the step-up lands on the tab URL
    directly and the anchor scrolls when the section is present. The Settings
    hash resolver remains only for old `/dashboard/settings#<slug>` links.

  **The step-up returns to where it started (unit UP2, 2026-11-27; agent
  decision D-R4-8).** The fixed table of return paths gains the section
  `users` → `/dashboard/manage/users?add=user`. Reason (the user's report,
  2026-11-27: "tried to create a new one manually but nothing happens"): a
  step-up started from the Users page returned to Settings → Access →
  Sign-in and dropped the write. The return path still comes only from the
  fixed table, never from the request. `?add=user` opens the Add user dialog
  and is removed from the URL once read; it carries no draft (T32). When the
  password step is offered and the session is not recent, the step-up comes
  before the form; a step-up at submit returns to the empty dialog with
  "Confirmed. Enter the details again." The requirement itself is unchanged.

  | Test | Proves |
  |---|---|
  | T-UP12 | The section `users` returns to `/dashboard/manage/users?add=user` and to nowhere else; an unknown section returns nothing; recent authentication is still required for the write |
  | T-UP13 | Add user never ends silently: the step-up comes first for a stale session; a step-up at submit returns to the empty dialog with the notice; the result view or an error always shows |

- **UI.** On `REAUTH_REQUIRED` the dialog that sent the write (Role grants,
  or a Password users action or the password sign-in switch) shows "Confirm
  it's you" with the control for `session.user.authMethod` (a button for Entra;
  a password field otherwise; no code field since 2026-11-27, D38). It never replays the write: after the
  step-up the admin submits again. The unsent draft (its non-secret fields,
  e.g. target, role, reason; never a password, code or setup link) may be kept in `sessionStorage` and restored once, never in the
  URL. A second `REAUTH_REQUIRED` straight after a step-up shows an error
  ("Your sign-in could not be confirmed as recent") instead of starting
  another step-up. The UI may read `session.user.authTime` to ask first; the
  server check is the control.

## Audit log

- **Schema:** actor `oid` (or `system`), `action`, `target` (omitted only on `denied`), `teamId?`,
  sanitised `before`/`after` (never secrets or key values), `result`
  (`success` | `failed` | `denied`; `denied` amended 2026-11-14),
  `timestamp` (UTC), `requestId`, and `category` (`security` | `change`,
  amended R2 2026-11-12): `security` for `auth.master.*`,
  `auth.signin.error`, `role.grant`, `role.revoke` and every `denied` record
  — the field the Platform security alarm filters on; `change` otherwise.
  `before`/`after` keep only allowlisted keys with scalar, string-array or
  `{type,id}` values.
- **Semantics:** a successful write → exactly one `success`; a write that
  passed authorization but failed downstream → exactly one `failed`; a write
  refused by **authorization** → exactly one `denied` (below); any other
  rejection (`400`, `401`, `403 OPERATION_DISABLED`/`OPERATION_UNAVAILABLE`/`REAUTH_REQUIRED`,
  `404` for a target that does not exist, `409` version or
  `MANAGED_BY_SSO` conflicts) → none. `POST /api/account/password` from a
  session whose `authMethod` is not `password` is an authorization refusal:
  `403 FORBIDDEN` before parsing, with one `denied` record (action
  `localuser.update`, `route: { method: "POST", pattern:
  "/api/account/password" }`; D17; amended 2026-11-15, D36). Audit-log views and access-review
  exports are themselves audited.
- **Denied attempts (D17, (user) 2026-11-14):** a write refused with
  `403 FORBIDDEN`, with the `404` returned for an existing but out-of-scope
  target, or with `409 PRIVILEGED_TARGET` writes one `denied` record: actor,
  `action` (the operation; a route refused before parsing records the
  operation it serves, plus `route: { method, pattern }` with the route's
  fixed pattern, never the raw path), the error code (`code`:
  `FORBIDDEN` | `NOT_FOUND` | `PRIVILEGED_TARGET`; amended 2026-11-13, R2a; from 2026-12-01, unit AP1, also `CONFLICT` |
  `ALREADY_AFFILIATED` | `BAD_REQUEST` for the accept route's refusals of
  *Approve without a sign-in*, where the record's `code` equals the
  response's error code — coordinator ruling, AP1 review round 1: a `409` or
  `400` is never recorded as `FORBIDDEN`), and `target`/`teamId` only when they are already
  validated ids (otherwise omitted — raw path or body values are never
  recorded). `denied` records are **security events**: they feed the
  Platform security alarm. The record is a separate `PutItem` before the
  response; the response body, status and `404` parity are unchanged, and a
  failed record write increments the delivery metric instead of changing the
  response. To bound noise, each task keeps at most one `denied` record per
  actor and action per minute; repeats in that minute only increment a
  `DeniedSuppressed` metric. Read refusals stay metric-only (*Enforcement*,
  item 7).
- **Sign-ins and sign-outs (D18, (user) 2026-11-14):** every successful
  sign-in writes `auth.signin.success` and every explicit sign-out
  `auth.signout`, with the method (`entra`, `master`, `password`, `local`) and no
  claims. They are not security events. Master-user sign-ins also keep their
  `auth.master.*` security records; session expiry is not an action and is
  not recorded.
- **Covered:** role grants, group mappings, affiliations (add, remove, move,
  bind, invite accept — `affiliation.invite.accept`, unit INV1), admin scopes, visibility, identity links, password users (create, setup,
  reset, disable, delete, own password change, bind; the TOTP reset was
  removed 2026-11-27, D38, and its old records still parse), the
  password sign-in switch, accounts, the approval, sign-ins and sign-outs, denied write attempts, and the
  LiteLLM actions (LiteLLM spec — *Audit*), including the gateway
  configuration (`litellm.gateway.update`, LiteLLM unit L6, 2026-11-17),
  and the LiteLLM user links and user creation
  (`identity.litellm-link.set`, `identity.litellm-link.remove`,
  `litellm.user.create`, with the snapshot keys `mode` and `reason`;
  unit M3, 2026-11-18), the link's `mode` gaining `"sync"`, and the
  LiteLLM user sync (`litellm.user.sync`, `identity.litellm-pending.set`,
  `identity.litellm-pending.remove`; units SYNC1 and SYNC2, 2026-11-18;
  *LiteLLM user sync* — *Records*), and created-team edits (`appteam.update`,
  beside `appteam.create`; unit TP1, 2026-11-25), and created-team deletes
  (`appteam.delete`; unit TD1, 2026-11-27), the key requests
  (`litellm.keyrequest.create`, `.approve`, `.reject`, `.reveal`; unit L7,
  2026-12-01) and the monthly statement (`finance.statement.download`;
  unit L8, 2026-12-01). No snapshot holds a secret or a key value
  (`createUser` sends `auto_create_key: false`).
- **Atomicity:** a successful write's audit item is written **in the same
  `TransactWriteItems`** as the change, so neither exists without the
  other; a `failed` record is a separate `PutItem` after the downstream
  failure. The CloudWatch line is best-effort after commit; a delivery
  failure increments a metric that alarms.
- **Storage:** DynamoDB, append-only (`PutItem` only), plus one JSON line per
  record in the KMS-encrypted CloudWatch Logs group
  `/llm-usage-lens/<env>/audit` (a SIEM may subscribe). An id-only
  OpenTelemetry event accompanies each record.
- **Retention (D3, confirmed 2026-11-14):** 400 days in both stores (CloudWatch
  `retentionInDays: 400`; DynamoDB TTL `expiresAt`).

**Range, pages and search (unit AD1, 2026-11-27; user: "Pagination and
search").**

- **Range.** `GET /api/audit` takes `dateFrom` and `dateTo`
  (`DateRangeQuerySchema`, UTC days, 90-day cap) in place of `day`
  (superseded 2026-11-27: one day per request), and reads the day
  partitions in order, **newest first by default** (agent decision
  D-R4-12; supersedes D-SR1 for this table only; reason: oldest-first over
  a month opens on old records). One request reads at most 31
  day-partitions; the cursor continues.
- **Pages.** 50 records a page with an opaque cursor (agent decision
  D-R4-13).
- **Search.** `q` (2–100 characters, trimmed; `400` otherwise): a
  case-insensitive substring over `action`, `result`, `code`, the target's
  type and id and the actor id, plus the people whose name or email
  contains the text, as actor or as identity target (the identities are
  read on the server, bounded as the directory is). The `before` and
  `after` snapshots are never searched or returned. One request scans at
  most 2,000 records and answers how far it searched (`searchedTo`, a UTC
  day) with the cursor to continue (agent decision D-R4-14; reason:
  bounded reads).
- **The view is still audited:** one `audit.view` record per request, its
  target the range (`<from>..<to>`, or the day when they are equal). The
  search text is not stored. A bad cursor audits nothing.
- Roles unchanged: `internal-admin`, `internal-auditor`.

| Test | Proves |
|---|---|
| T-AD1 | The role table unchanged; a range over 90 days is `400`; newest first by default; at most 31 day-partitions per request; one `audit.view` record per request, target the range, without the search text; a bad cursor audits nothing |
| T-AD2 | The search matches by action, result, code, target, actor id and by a person's name or email; at most 2,000 records scanned, with the continuation; a `q` outside 2–100 is `400`; no snapshot field is searched or returned |

*How AD1 builds it (agent decisions, 2026-12-01, unit AD1; AD1 review B4).*
- **`searchedTo` is sent only when the search stopped at its scan limit**: with `q`, when the answer carries a cursor and the page is not full. Reason: the page can then tell "the search stopped at 2,000 records — Continue" from "the page is full — Next"; without `q`, or on a full page, the cursor alone says there is more.
- **The cursor comes from looking one record past the limit.** The read asks for one more record than it can return; only when that record exists does the answer carry a cursor. Reason: a cursor that leads to an empty page is never sent; the cost is one extra item per query. A cursor is also sent when a request ends on its 31-partition limit with older days left, even if that request's page is empty, so the next request continues (T-AD4).
- **One missing date takes the other.** With only `dateFrom` or only `dateTo`, the other copies it (one day); with neither, both are today (UTC). Reason: one date means that day, as the old single `day` did; never an open range, which would defeat the 31-day bound.
- The cursor is not bound to `q`: the range, the direction and both limits are checked again on every request, and the cursor's day must lie in the range, so a cursor reused with another search reads nothing outside what the caller may read.

## Rollout

`AUTH_ACCESS_MODE` (`open` | `enforce`) in `env.ts`; unset or invalid →
`enforce`; `open` is rejected when `APP_ENV=prod` and exists only to stage
the migration in `dev`. In `open` mode reads behave as v1, every write
except `internal-admin` account CRUD returns `403`, and every LiteLLM route
is disabled. Runbook: `docs/guides/auth-setup.md` — *Role-based access
rollout*.

## Data model additions

Same table `bedrock-usage`; no new GSI (new GSI1 prefixes never collide with
`DATE#`/`DEPT#`). Zod schemas in `packages/shared`, types via `z.infer`.

| Entity | PK | SK | GSI1pk | GSI1sk |
|---|---|---|---|---|
| Identity | `IDENT#{oid}` | `META` | `IDENTS` | `IDENT#{oid}` |
| IdentityLink | `IDENT#{oid}` | `LINK` | — | — |
| UsageKeyClaim | `USAGEKEY#{key}` | `OWNER` | — | — |
| Member affiliation (≤ 1) | `IDENT#{oid}` | `AFFILIATION` | `MEMBERS#TEAM#{id}` | `IDENT#{oid}` |
| Admin scope (≥ 0) | `IDENT#{oid}` | `ADMINSCOPE#{TEAM\|DEPT}#{id}` | `ADMINS#{TEAM\|DEPT}#{id}` | `IDENT#{oid}` |
| Role grant (in-app) | `IDENT#{oid}` | `ROLEGRANT#{role}` | `ROLEGRANTS` | `IDENT#{oid}#{role}` |
| Pending item | `PENDING#{emailOrUpn}` | `AFFILIATION` or `ADMINSCOPE#…` | `MEMBERS#…` / `ADMINS#…` | `PENDING#{emailOrUpn}` |
| GroupMapping | `GROUPMAP#{groupId}` | `META` | `GROUPMAPS` | `GROUPMAP#{groupId}` |
| Visibility | `VIS#{TEAM\|DEPT}#{id}` | `META` | — | — |
| PasswordUser (was LocalUser; amended 2026-11-14) | `LOCALUSER#{email}` | `META` | `LOCALUSERS` | `LOCALUSER#{email}` |
| SsoReservation | `SSOEXPECT#{OID\|UPN}#{value}` | `OWNER` | — | — |
| SsoRef | `SSOREF#{tid}#{oid}` | `OWNER` | — | — |
| PasswordSignIn | `GOVERNANCE` | `PASSWORD_SIGNIN` | — | — |
| SetupLink (amended 2026-11-14, R2b-2) | `SETUPLINK#{sha256(token)}` | `OWNER` | — | — |
| PerUserApproval | `GOVERNANCE` | `PER_USER` | — | — |
| AuditRecord | `AUDIT#{YYYY-MM-DD}` | `{timestamp}#{requestId}#{nn}` | — | — |
| AppTeam (management improvements D5, 2026-11-17) | `APPTEAM#{teamId}` | `META` | `APPTEAMS` | `APPTEAM#{teamId}` |
| AppTeamNameClaim (uniqueness of the name) | `APPTEAMNAME#{lower(trim(name))}` | `OWNER` | — | — |
| LiteLLMUserClaim (uniqueness of `litellmUserId`, D16) | `LITELLMUSER#{litellmUserId}` | `OWNER` | — | — |
| PendingLiteLLMLink (LiteLLM user sync, 2026-11-18) | `PENDING#{email}` or `PENDING#sso:<sha256>` | `LITELLMLINK` | `PENDINGLITELLMLINKS` | `PENDING#{emailOrOid}` |

`{nn}` is the record's two-digit index within its **request** (amended R2,
2026-11-12; "request" rather than "transaction" amended 2026-11-13, R2a):
one request can write several records (sign-in synchronisation, or two
domain calls), which `{timestamp}#{requestId}` alone would collide on. Every
audit `PutItem` carries `attribute_not_exists(SK)`, so a collision fails
loudly instead of overwriting (append-only, T18, T19).
The role literals the shared schemas need (grantable and local-user roles)
live in `packages/shared` beside the group-mapping schema; the role *check*
stays in `lib/auth/` (Rule 50.3).

Every mutable item carries `version`; the `PasswordUser` item also carries
`credentialVersion` (D29; incremented by an own password change, a reset,
a disable and a delete; the TOTP reset was removed 2026-11-27, D38) and, after an own change,
`selfChangeSignedInAt`. Access patterns: caller's items
`Query PK=IDENT#{oid}`; a team's members/admins `Query GSI1` (paginated,
Rule 20.6); bind `Query PK=PENDING#{upn}`; visibility
`BatchGetItem`; audit by day `Query PK=AUDIT#{day}`; access review `Query
GSI1=IDENTS`. Password sign-in `GetItem PK=LOCALUSER#{email}`; setup `GetItem PK=SETUPLINK#{sha256(token)}` (holds the email and a TTL at the link expiry; only the token hash is ever stored); bind
`GetItem` on `SSOEXPECT#OID#{oid}` and `SSOEXPECT#UPN#{upn}`. Created
teams `Query GSI1=APPTEAMS` (paginated, Rule 20.6); one team `GetItem
PK=APPTEAM#{teamId}`. An `AppTeam` holds `teamId`, `name`, `departmentId`,
`departmentName` (the registry's name at creation), `createdBy` (`oid`),
`createdAt` and `version`; it goes through the storage boundary below
(`lib/data/access/app-teams.ts`). Unique usage keys use `UsageKeyClaim` in the same
`TransactWriteItems` with `attribute_not_exists(PK)`.

A `PendingLiteLLMLink` holds the lower-cased `emailOrOid` key,
`litellmUserId`, `source: "sync"`, `version`, `createdAt`, `createdBy` and
`lastValidatedAt`. Its `LiteLLMUserClaim` names the pending key as owner
until the bind moves it to the `oid` (agent decision, 2026-11-18: the worker
fixes the claim's owner shape and records it here). It shares the partition
of the pending items of the same key (`PENDING#{key}`), so every reader that
queries a pending partition (`listPendingFor`, the Joiner bind) must skip
`SK = LITELLMLINK` rather than parse it as a pending member or admin scope;
the bind of the LiteLLM link reads it with a `GetItem` (agent decision,
2026-11-24, spec for SYNC1; reason: on `main` `listPendingFor` parses every
item of the partition as a `PendingItem`, so the new item would fail it). The
sync's lease is in the LiteLLM spec — *Data model additions*.

*Agent decisions, 2026-11-24, unit SYNC1 Green A (names the spec left open;
reason: every later unit imports them).* (1) The claim's owner is the pending
key itself (the lower-cased email or the `oid`), stored in the claim's `oid`
field, so `getLiteLLMUserOwner` returns the key until the bind moves it.
(2) The shared module is `packages/shared/src/schemas/litellm-user-sync.ts`;
the plan's user outcomes are `link-existing` (with `oid` and `matchedKey`
`oid` or `email`), `create-pending`, `already-linked`, `already-pending`,
`remove-pending` (the clean-up of a placeholder, with `reason: removal-guard`
when the guard holds it back) and `skip` (with one reason from the Users
table); the plan also carries `memberships`, `drift`, `notPlaced`, `counts`,
`truncated` and `planHash`; the apply result is `{ runId, results, remaining }`
whose change rows are `{ litellmUserId, outcome, status: applied | refused,
reason? }`. No row carries `sso_user_id`. (3) The key constants are
`PENDING_LITELLMLINK_SK` and `PENDINGLITELLMLINKS_GSI1PK`
(`lib/data/access/keys.ts`); the lease's keys are in `lib/data/litellm/keys.ts`.
(4) `LiteLLMLinkModeSchema` gains `sync`, while the `PUT` body keeps `match` and
`manual` only, so a caller cannot claim an automatic link (T-MI1, T-SY1). (5) The
lease's `expiresAt` is `leaseUntil` plus one hour, for clean-up only; a renew
checks the owner only, so a run whose lease passed but was not taken may renew.
(6) The audit snapshot keys `runId`, `trigger`, `truncated`, `planHash`,
`skipped` and `matchedKey` are kept; `sso_user_id` never is.

*Agent decisions, 2026-11-24, unit SYNC1 Green B (rules the spec left open;
reason: the domain function and the sign-in link need them, and the tests
pin their effects).* (1) The link route's `match` mode calls the one match
function with `{ storedEmail: true }`: it compares the identity's stored
email, as before, because an admin confirms the pair in a dialog (T-MI1);
the automatic paths (the sync, the sign-in link) use the SM3 keys (UPN, never
the `email` claim). Reason: the existing M3 route tests and behaviour stay
unchanged and the comparison is still one function. (2) `searchUsers` returns
the reduced rows it always did (LiteLLM spec — *Reads*, L3b); the sync asks
for `user_role` and `sso_user_id` with `withIdentity: true`. Two callers do:
the sync, and the Team page members read's **Add to team** match
(`lib/api/member-placement.ts`, *Placing a person by hand*; amended
2026-11-25, INV2 review R2-B1). (3) The sync's people are the Entra identities (by UPN and `oid`)
and the password users not yet bound (by sign-in email and the reserved
`expectedOid`); the master user and a dev login are never matched. (4) The
audit snapshot also keeps `counts` (a string list such as `applied=3`),
for the summary record. (5) The plan hash covers the user rows, the
placeholder removals and the membership rows, not the drift. (6) A manual
apply on a held lease is `SYNC_RUNNING`; a scheduled one returns the
`locked` skip with its summary. The `syncLiteLLMUsers` switch is read by the
scheduled run; the routes read it before calling (`403 OPERATION_DISABLED`).
(7) A pending person placed in a team gets a pending affiliation through the
existing `createPendingItem` (audit action `pending.create`, keyed by the
person's email), not `affiliation.add`, which is the action for a person
with an identity. (8) A placeholder whose LiteLLM user now has another email
is `claimed` in that run (its claim is still the old key), is removed after
`getUser` confirms, and the next run creates the new one. (9) The apply
makes its changes in this order — placeholder removals, links and pending
links, memberships — takes the first 500, and renews the lease before each
batch of 25. (10) At a sign-in a refused or failed link step (another owner
of the claim, a version conflict, a DynamoDB error) leaves the placeholder and
never fails the sign-in; an unexpected error is recorded on the span.
(11) The plan row's `matchedKey` is `oid` or `email` everywhere: the shared
response schema, the audit record and the route use the same value, with no
mapping (supersedes the earlier `entra-id` value; coordinator and tdd ruling,
2026-11-24).

**Storage boundary (D26, amended 2026-11-14).** The access-control store is
replaceable (D21: DynamoDB now, Aurora later):

1. **One layer.** Every read and write of the entities above goes through
   domain functions in `apps/dashboard/lib/data/access/**` (for example
   `createPasswordUser`, `bindToEntra`, `moveAffiliation`, `grantRole`,
   `appendAudit`). Route Handlers, Server Components, `auth.ts` and the
   policy module call only these; none of them sees a key, item shape,
   expression or DynamoDB error type.
2. **Operations own their transactions.** A change and its audit record are
   committed inside one domain function (`TransactWriteItems` today, a SQL
   transaction later); callers never assemble transactions.
3. **Storage-neutral schemas.** The Zod schemas in `packages/shared` describe
   people, memberships, grants and records; the key builders for the
   prefixes above live inside the storage layer, not in `packages/shared`
   (the collector never needs them). Cost-data keys (`ACCT#`, `DAILY#`,
   `SYSTEM`) stay shared. *Amended 2026-11-13 (R2a):* the builders sit in
   `apps/dashboard/lib/data/access/keys.ts`, which holds pure functions only
   and no `server-only` import, so the DynamoDB-Local seed scripts can use
   it; a structural test allows imports of it only from
   `apps/dashboard/lib/data/access/**` and `scripts/**`. R1's `identPk` moves
   there in R2b.
4. **Portable ids and cursors.** Identity ids (`oid`, `local:<uuid>`,
   `master:`) are plain strings; list functions return an opaque, signed
   cursor, never a raw `LastEvaluatedKey`.
5. **Behaviour tests.** Integration tests assert each domain function's
   behaviour (results, uniqueness, atomicity, audit) against DynamoDB Local,
   not item layouts, so the same suite can certify another implementation.

## API routes (additions)

All follow Rule 10.3 and set `Cache-Control: private, no-store`.

| Route | Methods | Permission |
|---|---|---|
| `/api/health` | GET | **None** — the one unauthenticated route; `{ data: { status, dependencies } }` |
| `/api/me`, `/api/me/usage` | GET | Any signed-in role |
| `/api/teams/[id]/visibility`, `/api/departments/[id]/visibility` | GET, PUT | Read in scope; write per matrix |
| `/api/teams/[id]/members` | GET, POST | Per matrix; POST: `409 ALREADY_INVITED` (unit TM2, 2026-11-27) |
| `/api/teams/[id]/members/[oid]` | DELETE | Per matrix |
| `/api/teams/[id]/members/pending/[key]/accept` | POST `{ oid, reason? }` or `{ withoutSignIn: true, displayName?, reason? }` (strict; `reason` optional (unit TM2, 2026-11-27); from 2026-12-01, unit AP1, one of the two shapes) | Per matrix (accept a pending invite); `403` before parsing without the permission; rules in *Accept a pending invite* (unit INV1) |
| `/api/teams/[id]/members/pending/[key]/candidates` | GET (`?q=` for `internal-admin` and `internal-org-admin` only; superseded 2026-11-27, unit TM2: no `q`) | Per matrix (accept a pending invite); the candidate identities of *Accept a pending invite*, at most 10, `oid`, display name, UPN and email only (unit INV1); each row also carries `exact` and `signal` (`upn`, `guest-upn`, `email`, `litellm-link`, or `null` for a `?q=` search row (superseded 2026-11-27 by *Approve, a confirmation*, unit TM2: no `?q=` search row)) (unit INV2, *Placing a person by hand*) |
| `/api/teams/[id]/admins`, `/api/departments/[id]/admins` | GET, POST | Per matrix |
| `/api/teams/[id]/admins/[oid]`, `/api/departments/[id]/admins/[oid]` | DELETE | Per matrix |
| `/api/affiliations/[oid]/move` | POST `{ fromTeamId, toTeamId, version }` | Per matrix |
| `/api/access/org-units` | GET | `internal-admin`, `internal-org-admin`, `internal-auditor` (all), a department-scope admin (its departments and their teams), a team-scope admin (its teams, `departments: []`); everyone else `403` (D37; names sorted ascending): `{ data: { teams: [{ id, name, departmentId }], departments: [{ id, name }] } }` from the account registry (every `AccountMeta` item, active or not, deduplicated by id; sorted by name — teams and departments alike), not from rollups; scope read per request. Feeds the Settings access pickers. *Amended 2026-11-17 (management improvements D5):* `teams[]` also lists the created app teams (`AppTeam`), each row gaining `hasAwsAccount` (`false` for a created team); *amended 2026-12-02 (unit DP1):* `departments` also lists the departments of the created teams, under the same scope rule; a scoped admin sees a created team when its scope covers it |
| `/api/role-grants` | GET, POST | `internal-admin` (GET also `internal-auditor`); POST **re-auth** |
| `/api/role-grants/[oid]/[role]` | DELETE | `internal-admin`; **re-auth**; revoking a grant that does not exist → `404` (not `409`; amended 2026-11-15) |
| `/api/group-mappings`, `/api/group-mappings/[groupId]` | GET, POST, PATCH, DELETE | `internal-admin` (GET also `internal-auditor`) |
| `/api/identities`, `/api/identities/[oid]/links` | GET, PUT | `internal-admin` (GET also `internal-auditor`); never opened to scoped admins (D37) |
| `/api/identities/directory` | GET | `internal-admin`, `internal-org-admin`, `internal-auditor`; everyone else `403`. From 2026-11-23 (unit ST1, D-ST2; user, 2026-11-18) the route takes `q` (Zod, trimmed, 1–100 characters), a search by name, email or UPN that returns at most 10 results, for the same callers, through `searchIdentities(q, limit)` in `lib/data/access/identities.ts` (server cap 10; GSI1 `IDENTS` pages until the limit, never a Scan; only rows the unfiltered directory shows; no cursor; agent decision with the coordinator's ruling, 2026-11-23, reason: the route stays off access keys and store internals); a lead still gets no people search (D37) and is `403`. Reason: the Settings identity pickers become a search box. The people list of Management → Users and the LiteLLM users tab (management improvements D15, D16, 2026-11-17; *LF1, 2026-11-24: the tab no longer reads this route's link state — it shows the link state in the selected user's detail from the `GET /api/litellm/users` list rows, and the directory serves Management → Users*): per identity `oid`, `displayName`, `email`, `authMethod`, `memberTeamId`, and the LiteLLM link state (`linked` with `litellmUserId`, or `none`); with `?include=litellmMatch` each unlinked row on the page also carries `match` from `findUserByEmail` on its verified email (read only, nothing written). 25 rows a page, opaque cursor; no usage identities or aliases. Agent decision: org-admin approves LiteLLM user links (user, Q4) and needs to see whom it links; it already manages every team, and D37's restriction is about scoped admins. From 2026-11-24 (unit US1, D-US3, D-US3a; user, 2026-11-18): the list takes `sort` (Zod enum `name`, `email`, `createdAt`, `lastSignInAt`, `team`; default `name`) and `dir` (`asc`, `desc`; default `asc`); any other value is `400`. The route reads at most 2,000 identities per request, sorts them in memory with a stable tie-break on `oid` (the precedent of Rule 20.7 for bounded lists), then pages 25 rows; over the bound the response carries `truncated: true` (otherwise `false`). A row without the sort value (no `createdAt` on a record written before US2, no team for `team`) sorts last in both directions. `team` sorts by the team's display name, else its id. The cursor encodes the sort and the direction, so a cursor from another sort or direction is `400`. Each row also carries `createdAt` (when the record has it) and `lastSignInAt`. `q` keeps its own search path (at most 10, no cursor) and takes no `sort`. Nothing of the list is cached (Rule 60.10); a lead is still `403`. Agent decisions (2026-11-24, US1): the empty-sort-value rule, the team sort value, and `q` without sort, because a search result of at most 10 needs no order and the bound keeps the in-memory sort cheap. The cursor is a signed offset into the list as sorted on each request (no snapshot), so a person added or removed between two page reads can shift a row by one place; accepted, because the list is bounded, read by three roles and refreshed on the next load (agent decision, 2026-11-24, US1). `sort=team` reads each listed person's affiliation (at most 2,000, 20 at a time) to order by team; the other sorts read affiliations only for the 25 rows of the page. When `truncated` is `true`, the order is partial: only the first 2,000 identities in GSI1 `IDENTS` order are sorted, and the panel says so (agent decision, 2026-11-24, US1 round 2). **D-US2a** (planner decision, 2026-11-23, Rule 00.3): a person's record carries `createdAt`, written once at the first sign-in and never changed (written since unit US2); a record written before that has none, its Created cell reads "—" and it sorts last in both directions. No backfill, because the true date is unknown and `lastSignInAt` is not it. **D-US3a** (planner decision, 2026-11-23): the record has no `updatedAt`, so that sort key is dropped (superseding the plan's D-US3 list) and `lastSignInAt`, which every record has, replaces it; the keys are `name`, `email`, `createdAt`, `lastSignInAt`, `team`, each a column the three readers see. |
| `/api/identities/[oid]` | GET | `internal-admin`, `internal-org-admin`, `internal-auditor`; everyone else `403`; an unknown `oid` `404` (unit US2, D-US6, 2026-11-23). One person for the user page (Design System — *Management pages*, *The user page*): `oid`, `displayName`, `email`, `upn`, `authMethod`, `createdAt`, `lastSignInAt`, the team membership and lead scope, the LiteLLM link state, usage identities and aliases and global role grants (admin, auditor, and org-admin read-only: the user, 2026-11-23, D-US11), and — **absent otherwise (D-US12)** — a password user's SSO reference and bound date (admin, auditor; not in an org-admin's body). Never a password hash, a TOTP secret, a lockout state, a setup token or the tenant id. Read per request, never cached (Rule 60.10). The response carries the caller's allowed actions on that person, computed on the server from the effective roles, so the page offers only those, and the `version` of each item a write route takes (agent decision, 2026-11-24, US2). From 2026-11-25 (unit UP1, D-R3-13) `litellm.state` may be `match`, with the matched LiteLLM email and user id, **only** for a caller who may link (`internal-admin`, `internal-org-admin`); for an auditor an unlinked person is `none`. The match is the lookup the people list uses. *Agent decision D-UP1a (2026-11-25, UP1; Rule 00.3): the match is a suggestion only, never a binding (the binding rule stays the* Same person *match); the route makes one lookup, only when the caller may link and the person is unlinked; when LiteLLM is not configured (LD37), in open mode, or unavailable, the state is `none` and the page still answers `200` — the reason: the people list also falls back to rows without a match on an outage, so the page and the list agree.* |
| `/api/identities/litellm-sync` | GET; POST `{ planHash }` | `internal-admin`, `internal-org-admin`; everyone else `403` (the POST before parsing, with one `denied` record `litellm.user.sync`). GET: the plan — users, memberships, drift, the people not placed, counts, `truncated`, `planHash`; LiteLLM not configured → `200` with `configured: false` and no LiteLLM call (LD37). POST: applies when the hash is equal, else `409 PLAN_CHANGED`; a truncated plan `409 PLAN_TRUNCATED`; a run in progress `409 SYNC_RUNNING`; returns the results and `remaining`. Never cached. Rules in *LiteLLM user sync* (units SYNC1, SYNC2) |
| `/api/identities/pending-links` | GET; DELETE `{ email, version }` or `{ litellmUserId, version }` (a non-email row; GET returns `email` only for an email key; GET also takes `q` (unit UP2, 2026-11-27) and each row carries `hasPasswordUser`) | GET: `internal-admin`, `internal-org-admin`, `internal-auditor`; 25 rows a page, opaque cursor; feeds the **Not signed in yet** panel of Management → Users (Design System — *Sync from LiteLLM*). DELETE: `internal-admin`, `internal-org-admin`; removes the pending link and releases its claim; audited `identity.litellm-pending.remove` |
| `/api/identities/[oid]/litellm-link` | PUT `{ litellmUserId, mode: "match" \| "manual", reason?, version }`, DELETE `{ version }` | `internal-admin`, `internal-org-admin`; own `oid` `403`; rules in *LiteLLM user links* (D16) |
| `/api/teams` | POST `{ name, departmentId }` or `{ name, departmentName }` (unit DP1, 2026-12-02) | `internal-admin`, `internal-org-admin`; `201` with the `AppTeam`; rules in *Created app teams* (D5, D6). `GET /api/teams` stays the Bedrock team list (Data Model — *API Routes*) |
| `/api/teams/[id]` | PATCH `{ name, departmentId }` or `{ name, departmentName }`, plus `version` (unit DP1, 2026-12-02) | `internal-admin`, `internal-org-admin`; created teams only; versioned; audited `appteam.update` (unit TP1, 2026-11-25) |
| `/api/teams/[id]` | DELETE `{ version }` | `internal-admin`, `internal-org-admin`; created, empty teams only (`409 TEAM_NOT_EMPTY` otherwise); versioned; audited `appteam.delete`; rules in *Delete a created team* (unit TD1, 2026-11-27) |
| `/api/governance/identity-map-rules` | GET, PUT | GET `internal-admin`/`internal-auditor`; PUT `internal-admin` (versioned, audited; D27) |
| `/api/governance/identity-map-rules/suggestions` | GET | `internal-admin`/`internal-auditor`; read-only, not audited; confirming a suggestion is `PUT /api/identities/[oid]/links` (D27) |
| `/api/password-users`, `/api/password-users/[email]` | GET, POST, PATCH, DELETE | `internal-admin` (GET also `internal-auditor`); POST returns the setup link once and also writes the identity record (unit UP2, 2026-11-27); POST and DELETE **re-auth**; DELETE takes the user's `version` (optimistic concurrency, *Enforcement* item 6; amended 2026-11-15); PATCH (enable or disable; and, from unit US2, 2026-11-23, `displayName` with the user's `version` — the name only, never the email, never an SSO-bound user, audited; a stale `version` is `409`, coordinator ruling Q-B1, 2026-11-24) not |
| `/api/password-users/[email]/reset` | POST | `internal-admin`; **re-auth** (new setup link once). `/api/password-users/[email]/totp-reset` removed 2026-11-27 (D38) |
| `/api/account/password` | POST | The signed-in password user (own password; current password required; no code since 2026-11-27, D38); another `authMethod` → `403` with a `denied` record (D36). Used by the Account page `/dashboard/account` (D30) |
| `/api/governance/password-sign-in` | GET, PUT | GET `internal-admin`/`internal-auditor`; PUT `internal-admin`, **re-auth** |
| `/api/governance/per-user-approval` | GET, PUT | GET `internal-admin`/`internal-auditor`; PUT `internal-admin` |
| `/api/audit`, `/api/access-review` | GET | `internal-admin`, `internal-auditor` (audited). From 2026-11-24 (unit SRT1, D-SR1; coordinator ruling): `GET /api/audit` takes `dir` (`asc` oldest first, the previous order and the default; `desc` newest first), a Zod enum, any other value `400`; only the query direction changes (scope, day and cursor unchanged); the signed cursor carries the direction, so a cursor from one direction is `400` under the other. From 2026-11-27 (unit AD1, D-R4-12…14; *Audit log* — *Range, pages and search*): `dateFrom`, `dateTo` replace `day`; `q`; `dir` defaults to `desc`; 50 a page. |
| `/api/litellm/users/[litellmUserId]/reset-spend`, `/api/litellm/proxy-teams/[litellmTeamId]/members/[litellmUserId]/reset-spend`, `/reset-budget` (POST), `/api/litellm/proxy-teams/[litellmTeamId]/members` (GET) (unit RS2, 2026-11-19) | GET, POST | Per *Reset by LiteLLM ids* under *Permission matrix*; LiteLLM spec — *API routes* |
| `/api/budget-reset-requests`, `/api/budget-reset-requests/mine`, `/api/budget-reset-requests/[id]/approve`, `/deny`, `/api/notifications`, `/api/notifications/read`, `/api/budget-resets` (unit M4, 2026-11-17) | GET, POST | Per *Budget reset requests* under *Permission matrix*; shapes in the [Data Model spec](2026-05-15-data-model.md) — *API Routes* |
| `/api/litellm/key-requests`, `/api/litellm/key-requests/[id]/approve`, `/reject`, `/reveal` (unit L7, 2026-12-01) | GET, POST | Per its rows under *Permission matrix*; LiteLLM spec — *API routes* |
| `/api/finance/statement` (unit L8, 2026-12-01) | GET (CSV) | Per its row under *Permission matrix*; LiteLLM spec — *API routes* |

**`/api/me` scope fields (agent decision D-R5-3, 2026-11-16).** `GET
/api/me` also returns the caller's own resolved scope: `global` (boolean),
`memberTeamId` (string or `null`), `memberTeamVisible` (boolean),
`teamScopes` and `departmentScopes` (id arrays). Reason: the My usage page
and the client navigation share one source and no new route is needed (so
nothing new to register). No other person's data appears. The scope is
authorization data and is read per request on the server; the client hook
caches it for at most 60 seconds, so a role or scope change shows in the
navigation and notices within that bound, while every page and route
enforces the current scope regardless.

**`/api/me` `leadEmail` and own usage `byModel` (agent decisions, Slice B2,
2026-11-17; coordinator approved the overlap).** Both fields are additive
and optional.
- `leadEmail` (string or `null`): at most one email, of a lead of the
  caller's **own member team** — a team-scope admin of that team from the
  stored admin scopes, read per request and never cached (Rule 60.10).
  `null` when the caller has no member team or no such lead is known.
  Never a list, never another team's lead, never a global admin. A
  **global admin** here is any holder of a global role — `internal-admin`,
  `internal-org-admin`, `internal-auditor`, or the legacy `Admin` alias
  outside `APP_ENV=prod` — by stored grant or last-seen roles. An SSO
  admin scope suspended during a groups overage (*Group overage* item 6)
  does not count; a failed lookup returns `null` and is recorded, never
  failing the whole response (B2 review, 2026-11-17). Reason:
  My usage's "Request a budget increase" link addresses the caller's lead
  (Design System — *Management pages*) and no other route exposes it; one
  address limits what a member learns about other people.
- `byModel` on `GET /api/me/usage`: the caller's own usage per canonical
  model, under the same scope and Organisation-cap rules as the existing
  fields (LD23, LD27 apply to anything per-user); its costs sum to the own
  total. Reason: My usage's spend-by-model breakdown, without a new route.

**Names in management lists (D37).** The `GET` rows of
`/api/teams/[id]/members`, `/api/teams/[id]/admins` and
`/api/departments/[id]/admins` carry `displayName` and `email` from each
bound person's identity (`null` when unknown); pending rows carry their
email or UPN. Only the rows of the requested, in-scope team or department
are returned, so a scoped admin sees the names of the people they manage
and no one else's, without `/api/identities`.
*Amended 2026-11-24 (unit US2, D-US11, the user's decision of
2026-11-23):* the global readers (`internal-admin`, `internal-org-admin`,
`internal-auditor`) read one person through `GET /api/identities/[oid]`,
which for `internal-org-admin` includes the global roles and usage
identities read-only; scoped admins still never read `/api/identities`.

**Error-code registry:** `UNAUTHORIZED` (401), `FORBIDDEN` (403),
`REAUTH_REQUIRED` (403, a **re-auth** write without a sign-in in the last
15 minutes; *Recent authentication*), `BAD_REQUEST` (400), `NOT_FOUND` (404), `CONFLICT`,
`MANAGED_BY_SSO`, `ALREADY_AFFILIATED`, `SSO_BOUND` (409, the password user is bound to Entra; amended 2026-11-14), `WEAK_PASSWORD` (400), `INTERNAL` (500), and from the
[LiteLLM spec](2026-11-10-litellm.md): `OPERATION_DISABLED` (403, operation
toggle off), `OPERATION_UNAVAILABLE` (403, Enterprise-only on OSS, an OSS-only
operation on Enterprise, or an SSO-off-only operation with SSO enabled (LW1),
or any LiteLLM route in `open` mode), `LITELLM_UNAVAILABLE` (503, not configured,
unreachable or rejected upstream), `PRIVILEGED_TARGET` (409, target LiteLLM
user holds a proxy role), `TOO_MANY_MEMBERS` (422, an app team above 200 members
on the member-sum view; LiteLLM spec, L4b, LD34), and from the [System Architecture spec](2026-05-15-system-architecture.md) — *Configuration file*: `CONFIG_FILE_LOCKED` (409, the setting is set in `config.yaml`; added 2026-11-17, unit CFG). The audit `code` of a `denied` record also takes `CONFLICT`, `ALREADY_AFFILIATED` and `BAD_REQUEST`, equal to the response's code (accept route, unit AP1, 2026-12-01; *Audit log*, D17). A new code is added here first. A bad or foreign list cursor returns `400` `BAD_REQUEST`; `BAD_CURSOR` is internal to `lib/data/access` and never reaches a response (decided 2026-11-14).

## Decisions

| # | Problem | Options | Choice and reason |
|---|---|---|---|
| D1 | How users get team access | explicit in-app affiliation / Entra group owners via Graph / derived from `byUser` | **Explicit affiliation plus SSO group mapping** — no Graph secret, no group-ID code; usage derivation rejected. Graph group-owner membership recorded as a later option |
| D2 | Stale windows | 14 / 30 / 90 days | **30 days pending, 90 days inactive** (quarterly review cycle) |
| D3 | Audit retention | 1 y / 400 d / 7 y | **400 days, both stores** — confirmed (user, 2026-11-14) |
| D4 | Session caps | 8 h for all / shorter for privilege | **8 h; 4 h with `internal-admin`/`internal-org-admin`; 1 h master user** |
| D5 | Visibility defaults | open / least privilege | **team `visible`, user `own`, department `hidden`, cap `own`** |
| D6 | Privacy wording | — | Proposed below — **(user)** with DPO/HR |
| D7 | Local login role without Entra | Admin / Viewer | **`internal-admin` by default** (user, 2026-11-10) |
| D8 | Role of an SSO user with no app role | deny / viewer | **`internal-viewer`** (user); data stays membership-gated; malformed claims fail closed |
| D9 | Managing users without SSO | none / local users | **Local users, local-login mode only** (user) — **superseded by D20** (2026-11-14) |
| D10 | Database | DynamoDB / Aurora Serverless v2 | **DynamoDB** — key lookups, small data, invariant in keys, transactions; Aurora adds a VPC cluster, credentials, migrations, connection handling and resume latency (against shared-contracts §7 minimum resources). **Revisit** on per-request relational reporting, > ~100k identities or SQL access for finance | *Re-examined 2026-11-14 (D21): DynamoDB now, Aurora later behind the D26 boundary.*
| D11 | Role model | four Entra roles / global + scoped (LiteLLM) | **Global `internal-*` + scoped `internal-team-admin`** (user) |
| D12 | Cardinality | multi-team members / single | **Member of ≤ 1 team; `internal-team-admin` on ≥ 1 scopes** (user) |
| D13 | SSO vs UI | UI / SSO / last write | **SSO > UI > none, per item** |
| D14 | Org-wide team administration | only `internal-admin` / separate role | **`internal-org-admin`** (user) — keeps `internal-admin` small |
| D15 | Who grants `internal-admin` | Entra only / also in-app | **Entra or in-app by `internal-admin` only**, with re-auth, reason, audit, alarm (user) |
| D16 | Password login | none / master user | **One master user = `internal-admin`**, Argon2id, ~~TOTP in `prod`~~ (superseded 2026-11-27, D38: no code), lockout, 1 h (user); amends *Sign-in providers* |
| D17 | Refused write attempts | none / every rejection / authorization refusals only | **Authorization refusals only** (`403 FORBIDDEN`, out-of-scope `404`, `409 PRIVILEGED_TARGET`), recorded as `denied` security events, one per actor and action per minute per task (user, 2026-11-14) — validation errors and conflicts are noise. *Exception (2026-12-01, unit AP1, coordinator ruling): the accept route (`POST /api/teams/[id]/members/pending/[key]/accept`) records every refusal, its `denied` code equal to the response's code (`BAD_REQUEST`, `CONFLICT`, `ALREADY_AFFILIATED`, `FORBIDDEN`, `NOT_FOUND`); see* Audit log *and D-AP-5.* |
| D18 | Ordinary sign-ins | master only / all | **All sign-ins and sign-outs**, not security events (user, 2026-11-14) — who used the dashboard and when |
| D19 | Production before SSO is approved | Entra required / master only / Pre-SSO mode | **Pre-SSO mode**: `prod` without Entra when the master user (~~with TOTP~~; superseded 2026-11-27, D38: no code) is configured; everyone else uses password users; SSO later by configuration only (user, 2026-11-14) |
| D20 | Managing users without SSO | dev-only local users / password users | **Password users in every environment**, admin-created, with the SSO reference stored for later binding (user, 2026-11-14) |
| D21 | Where password users and the access-control data live | Aurora Serverless v2 / DynamoDB | **DynamoDB now, Aurora later** (user, 2026-11-14): the same table as written above; the user accepts Aurora's resume delay and may move the access-control data to it. The move and every action it needs are parked in `docs/future-improvements.md` — *Aurora Serverless v2 for access-control data*; the storage boundary (D26) keeps it a one-layer change |
| D26 | Keeping the store replaceable | DynamoDB-shaped code / storage boundary | **Storage boundary** (*Data model additions*): every access-control read and write goes through domain functions in `apps/dashboard/lib/data/access/**`; nothing outside it sees a key, item or query (user, 2026-11-14) |
| D27 | Session names that are not emails | manual aliases only / fuzzy matching / admin mapping rules | **Admin mapping rules that suggest exact aliases**, confirmed one by one or per rule (user, 2026-11-14) — fast for many users, still exact and auditable. *Amended 2026-11-18 (user):* the LiteLLM user sync and the sign-in link link a LiteLLM user on an exact Entra id or email match without a click per person (*LiteLLM user links* — *LiteLLM user sync*). Usage-identity aliases are unchanged: still suggested and confirmed one by one |
| D22 | First password | admin-set temporary password / one-time setup link | **One-time setup link** (72 h, single use, fragment, hash stored); the admin never knows the password (user, 2026-11-14) |
| D23 | TOTP for password users | everyone / admin roles / none | **Required for any role above `internal-viewer` or any admin scope**, optional otherwise (user, 2026-11-14). **Superseded 2026-11-27 (D38).** |
| D24 | Password sign-in once Entra is configured | stop at once / switch | **Admin switch, on by default**; bound users are always refused; access review flags enabled password users (user, 2026-11-14) |
| D25 | Matching a password user to Entra | email claim / UPN / object id | **`expectedOid` when set, else `expectedUpn`**, tenant-checked, never the `email` claim or a guest UPN; conflicts flagged, never merged (user, 2026-11-14) |
| D28 | Proving a recent sign-in for global-role grants | `signedInAt` / any re-sign-in / credential time (`auth_time` for Entra) | **`authTime` from the credential check, 15 minutes, set only at sign-in; step-up is a full sign-in through the existing providers** (Entra `prompt=login` + `max_age=900`; the password otherwise — no code since 2026-11-27, D38; identifier from the session); `403 REAUTH_REQUIRED` after the role and origin checks, no `denied` record, a span event and later a counter (*Recent authentication*). (agent decision, 2026-11-15: a fresh credential check bounds the life of a stolen session; its open questions (denied record, `auth_time`, scope, cap restart) are resolved by D33) |
| D29 | Other sessions after a password change, reset, disable or delete | end at the cap / revoke | **Revoke:** `credentialVersion` on the `LOCALUSER` item, copied into the JWT at sign-in and checked per request for password sessions (uncached); the changing session gets the new version from the server through the `selfChangeSignedInAt` marker, never from an `update` payload (*Password users*; OWASP / ASVS: invalidate sessions on credential change). (agent decision, 2026-11-15: a stolen or left-open session must not survive a credential change) |
| D30 | Changing one's own password in the UI | route only / Account page | **Account page** `/dashboard/account` for password users, on `POST /api/account/password`; other methods see their sign-in method and no form. (agent decision, 2026-11-15: password users need a self-service change, and the Account page is the least new surface) |
| D31 | A password user who needs TOTP but never enrolled | new enrolment route / admin reset link | **Admin reset link**; its setup flow enrols TOTP when required — reuses the audited admin flow. (agent decision, 2026-11-15: it reuses the audited admin flow and adds no enrolment route) **Superseded 2026-11-27 (D38)**: the reset link sets a password only. |
| D32 | Last-admin checks | read then write / one transaction | **One `TransactWriteItems`** with a `ConditionCheck` on another enabled admin's items; concurrent removals conflict and one gets `409 CONFLICT` (*Enforcement* item 8; no TOCTOU on a lockout invariant). (agent decision, 2026-11-15: a read-then-write check leaves a lockout race) |
| D33 | D28's open questions | — | **No `denied` record** on `REAUTH_REQUIRED` (a challenge, not a refusal; the step-up sign-in is audited and a span event, later a counter, marks challenges); the **Entra `auth_time` claim** stays a user action (auth guide; fails closed without it); **re-auth extends** to password-user create, reset, TOTP reset (removed 2026-11-27, D38) and delete and to the password sign-in switch — not group mappings, memberships, visibility or links (sudo-mode practice, ASVS re-authentication before sensitive operations); the **return target** is the starting Settings section from a two-value allowlist; a step-up **restarts the session cap** (a new authentication issues a new session). (agent decision, 2026-11-15: each resolves a D28 question with the sudo-mode and ASVS precedent) |
| D33a | Where the step-up returns | the starting section's `#section` fragment as a hard requirement / the final Settings tab URL | **The step-up returns to the final Settings tab URL; the `#section` fragment is best-effort**, because Next drops fragments on server-action redirects. Landing on the tab satisfies D33, since the tab holds the section. (agent decision, coordinator, 2026-11-17, under the user's delegation: the framework cannot carry the fragment and the tab already shows the section)  |
| D34 | Pending and stale lists in Settings | build now / defer | **Build now, in 4R.4** (user, 2026-11-15, reversing the orchestrator's earlier deferral): a Settings list of pending and stale items with a scoped read route, test-first. The access review keeps flagging stale items |
| D35 | Non-person key and D27 matching | canonicalise the ARN / keep it raw | **`byUser` keeps the raw non-person key; D27 rules match on the session name** (after the last `/` or `:`) — the spec follows the tested code; raw ARNs are stored lower-cased by the links key schema. (agent decision, 2026-11-15: the spec follows the tested code; 2026-11-16: lower-casing recorded) |
| D36 | `POST /api/account/password` from a non-password session | no record / `denied` | **One `denied` record** — it is an authorization refusal (D17). (agent decision, 2026-11-15: a refusal is an authorization event (D17)) |
| D37 | Access pickers and names for scoped admins | rollup teams and bare `oid`s / registry and names | **Pickers read the account registry** through `GET /api/access/org-units`, scoped by the management-read rule; **members and admins rows carry `displayName` and `email`** for in-scope rows; `/api/identities` stays `internal-admin`/`internal-auditor` (least privilege). (agent decision, 2026-11-15: least privilege; approved by the user, 2026-11-15, for in-scope rows only) |
| D38 | Authenticator codes | keep for admin roles / password users only / everyone | **Authenticator codes are removed, for password users and for the master user, in `prod` too** (the user, 2026-11-27: "Remove Authenticator code for login - we dont need it"; "we dont need Authenticator code when you 'Add user' and set password - this process should be simpler"; asked for whom, the user chose everyone, and confirmed: "No authentication code for everyone. When sso is enabled, it redirect to microsoft login and authencation is managed there, externally from the app […] So REMOVE all authentication code input"). With SSO the second factor is Microsoft's, outside the app; the app itself asks for no code. Supersedes **D23** (a code required above `internal-viewer`), the code part of **D31** (the reset link sets a password only), "TOTP in `prod`" in **D16** and "(with TOTP)" in **D19**. Sign-in, setup, the step-up and the password change ask for a password only; the TOTP reset is removed. A password user's stored secret is ignored and deleted at their next successful sign-in or password change. `AUTH_MASTER_TOTP_SECRET` and `TOTP_KMS_KEY_ID` are accepted and ignored, and no longer required in `prod`. Unchanged: Argon2id, the password rules, the per-user and master lockout, the rate limit, the generic failure message, the single-use setup link, the master user's 1-hour session, the audit record and alarm on every master sign-in, and the rule that `prod` without Entra needs the master user. (user) |
| D39 | Link a LiteLLM administrator by hand (unit FU1; amends D16) | keep refusing / allow for admin only / allow for admin and org-admin | **Not adopted** (user, 2026-12-13): LK-D1 ("Allow same-email links only", *LiteLLM user links*) is kept; FU1's manual admin link was dropped before landing. A `manual` link to a `proxy_admin` or `proxy_admin_viewer` user stays `409 PRIVILEGED_TARGET`. |
| BP-D8 | Cookies on a host shared with another application (unit BP, added 2026-11-17) | `Path=/` everywhere / path-scope only / path-scope and app-specific names | **With a prefix, every cookie the app sets carries `Path=<prefix>`**, so the browser does not send it to the other application. The installed `next-auth` names its CSRF cookie `__Host-authjs.csrf-token` in secure mode, and `__Host-` is only accepted with `Path=/`, so path scoping needs another name (refined by BP-D12). (agent decision, 2026-11-17: requirement 3 of unit BP; security pass in the review) |
| BP-D10 | `authorized` under a prefix (unit BP, added 2026-11-17) | rely on Next's `nextUrl` / strip in `authorized` | **`authorized` (in `auth.ts`) strips the prefix from `nextUrl.pathname` itself and returns an explicit prefixed sign-in redirect.** With `AUTH_URL` set, next-auth rebuilds the request without Next's config, so `pathname` carries the prefix and `basePath` is empty; unchanged code would give an unauthenticated API call an unprefixed redirect instead of the JSON `401`. (agent decision, 2026-11-17) |
| BP-D11 | Redirects after sign-in, sign-out and error (unit BP, added 2026-11-17) | Auth.js default callback / one custom `redirect` callback | **One custom Auth.js `redirect` callback.** A relative URL gets the prefix. An absolute URL is accepted only if it is the same origin **and** inside the prefix (path equals the prefix or starts with `<prefix>/`). Anything else goes to `<prefix>/dashboard`, the existing landing. The same callback runs with no prefix: a refused URL then goes to `/dashboard` (previously the site root) and unparsable input falls back instead of throwing — stricter, never off the origin, the one intended change to the no-prefix behaviour. `pages.signIn` and `pages.error` carry the prefix. Reason: the default callback accepts any same-origin path, including the other application's paths, so a crafted `redirectTo` could leave the prefix. (agent decision, 2026-11-17) |
| BP-D12 | Cookie names under a prefix (unit BP, refines BP-D8; added 2026-11-17) | default names / path only / path and app-specific names | **With a prefix set, every Auth.js cookie gets `Path=<prefix>` and the name `llm-lens.<suffix>`** (`session-token`, `callback-url`, `csrf-token`, `pkce.code_verifier`, `state`, `nonce`), with `__Secure-` added statically when `AUTH_URL` is https and never `__Host-`. **A prefixed deployment must set an https `AUTH_URL`**: without it the cookies carry neither `Secure` nor `__Secure-` (pinned by `auth.base-path.test.ts`); the POC rule-mode steps set it. **Without a prefix, cookies are unchanged** (default names, `Path=/`). Reason: `__Host-` requires `Path=/`; a custom name loses the automatic `__Secure-`; the other application's `Path=/` cookies still reach `<prefix>/*` and the cookie parser keeps the first duplicate, so names must not collide. The e2e session forge takes the name and path from the same module as the auth config. `sidebar_state` (client cookie, `components/ui/sidebar.tsx`) also gets `path=<prefix>` when set. (agent decision, 2026-11-17) |
| BP-D14 | Redirect base and form under a prefix (unit BP, added 2026-11-17) | request origin / `AUTH_URL` origin; relative / absolute `Location` | **With a prefix set, the `redirect` callback resolves against the `AUTH_URL` origin, and `authorized` returns an absolute `Location` (`<prefix>/sign-in?callbackUrl=<prefixed path>`).** Without a prefix, behaviour is unchanged. Reason: Next normalises a loopback request host to `localhost`, so the configured origin is the stable same-origin reference; Next's proxy rejects a relative `Location`. The sign-out menu item keeps its form mounted on select (`components/layout/UserMenu.tsx`), because the menu closing unmounted the form before it submitted and sign-out never ran — a defect found by the prefixed e2e, present with or without a prefix. (agent decision, 2026-11-17) |

The unit's other decisions (BP-D1 to BP-D7, BP-D9, BP-D13, Q1 to Q3) are in [Platform — *Base path*](2026-11-10-platform.md).

**Proposed privacy wording (D6):** "LLM Usage Lens processes the AWS
sign-in identity and the Amazon Bedrock usage and cost attributed to it, to
allocate AI costs to teams and departments and control spend. The legal
basis is the company's legitimate interest in cost management **[to be
confirmed by the data protection officer]**. Per-user figures are estimates,
shown to the person themselves and — only after works-council /
data-protection approval — to their team or department administrators,
organisation administrators and auditors. Usage rollups are kept for
**[the configured retention]** and audit records for **[400 days]**."

## Threat model

| # | Threat | Mitigation | Test (unit) |
|---|---|---|---|
| T1 | Spoofing: forged or foreign-tenant token | Tenant-specific issuer; `tid` check; missing `oid` fails closed | R1 parser tests |
| T2 | Spoofing: UPN reuse inherits access | Bind once on `tid` + UPN (never `email`, never a guest UPN), then key by `oid` | R2 bind tests |
| T3 | Elevation: scoped admin acts outside scope | `can()` per action; `403` before parsing | R4 write matrix |
| T4 | Elevation: non-`internal-admin` grants a global role | Grant routes `internal-admin` only; mappings cannot target global roles | R1 schema, R4 grant matrix |
| T5 | Elevation: default viewer reaches team data | Data only through member/admin items | R3 "no affiliation" rows |
| T6 | Elevation: usage data grants access | `resolveScope` never reads `byUser` | R3 |
| T7 | Elevation: the dev login used in production or while Entra is configured; a bound password user signs in with the password (amended 2026-11-14) | Env rejection of the dev login, including its identity option; `sso-bound` users refused; password sign-in switch (D24) | R1 (dev login and env rejection); R2 (bound user refused); R4 (switch); L3c (identity option rejected in `prod` and with Entra configured) |
| T8 | Elevation: ambiguous/overage groups give the wrong team | Ambiguous → none; overage → none + scopes suspended | R2 resolver table |
| T9 | Elevation: privilege carried across a move | Move removes source team-scope admin atomically | R4 move test |
| T10 | Tampering: UI overrides SSO-managed item | `409 MANAGED_BY_SSO` | R4 |
| T11 | Tampering: lost update / cross-site write | `version` (`409`); same-origin check | R4 (same-origin check delivered 2026-11-11) |
| T12 | Disclosure: aggregates reveal out-of-scope cost | Aggregate after filtering; scoped org totals | R3 leak tests (perturb out-of-scope team) |
| T13 | Disclosure: department total reconstructed | Department `hidden`; visible totals are sums of visible rows | R3 leak test |
| T14 | Disclosure: cache serves another caller's rows | Scope-independent cache; auth data uncached; `private, no-store` | R3 back-to-back callers; header assertion |
| T15 | Disclosure: id probing | Identical `404` bodies | R3 |
| T16 | Disclosure: per-user data before approval | Organisation cap in `resolveScope` | R3 gate tests (enforcement); R4 (approval switch) |
| T17 | Disclosure: secrets or PII in logs/telemetry | Sanitised audit; id-only OTel; no claims logged | R2 sanitiser test |
| T18 | Repudiation: unrecorded change | Audit semantics (one record per success/failure) | R2/R4 audit tests |
| T19 | Repudiation: audit log edited | Task role `PutItem`-only on `AUDIT#`; CloudWatch copy | R2 CDK assertions on the task-role policy |
| T20 | Spoofing: master credential brute force or theft | Argon2id in SSM, lockout, 1 h session, audited + alarm, custody (the TOTP code was removed 2026-11-27, D38; *Residual risks*) | R1 (hash, TOTP, lockout, 1 h, one id-only security event per attempt); R2 (persistent audit record and its alarm) |
| T21 | Misconfiguration: `open` mode, or production with neither Entra nor the master user (amended 2026-11-14, D19) | Keyed on validated `APP_ENV=prod`; default `enforce`; unset `APP_ENV` fails validation; `prod` without Entra requires the master user (user name and hash) and fails closed without it; a set `AUTH_MASTER_TOTP_SECRET` or `TOTP_KMS_KEY_ID` is ignored, not an error (D38, 2026-11-27); CDK synth refuses neither | R1 env tests; 4R.2 env and CDK tests |
| T22 | Repudiation: probing writes outside one's permissions leaves no trace | `denied` records (D17) with the security alarm; unchanged response and `404` parity; per-minute suppression | R2 (record type, `requireAdmin` refusals); R4 and L4 write matrices (one `denied` per refusal, none on `400`, identical bodies) |
| T23 | Spoofing: password guessing or credential stuffing on password users | Argon2id; per-user lockout; dummy-hash work and one generic error for unknown, disabled, locked or bound users; common-password list; VPN-only reach (TOTP for admin roles removed 2026-11-27, D38); *from unit SV1 (2026-12-15, SV-D2):* id-only security events `auth.password.failure` and `auth.password.lockout` for a known credential | R2 (lockout, timing-equal paths, generic errors); R4 sign-in tests |
| T24 | Spoofing: a setup link is intercepted or reused | 32-byte token in the URL fragment; only its hash stored; 72 h; single use; shown once; reset or delete invalidates; setup audited | R2 (hash only, single use, expiry, invalidation); R4 e2e setup |
| T25 | Disclosure: an admin types the wrong email and the account sees another person's spend | Admin-only creation, audited; the email is shown at setup and in the user menu; uniqueness against identities, usage identities and aliases; access review | R2 uniqueness (`409`); R4 setup page shows the email |
| T26 | Elevation: an Entra identity binds to someone else's password user | Tenant check; `expectedOid` or `expectedUpn` only, never the `email` claim or a guest UPN; unique reservations and `SsoRef`; conflicts flagged, never merged | R2 bind tests (foreign `tid`, `#EXT#`, `email`-only match, duplicate reservation, existing Entra items) |
| T27 | Disclosure or replay of a password user's TOTP secret or code | **Closed 2026-11-27 (D38):** no secret is created or read; a stored one is deleted at the next sign-in or password change. (Was: envelope-encrypted secret, never returned; last used step stored, reuse refused) | R2 (stored value is ciphertext; replayed code refused) |
| T28 | Bypass: password sign-in sidesteps Entra Conditional Access once SSO is live | Bound users refused; password sign-in switch (D24); access review flag | R2 (bound refused); R4 (switch off refuses every password user) |
| T29 | Disclosure: another app, service or principal in the account reads user data (shared subnets, broad IAM) | Platform — *Data isolation*: table resource policy limited to named roles, optional VPC-endpoint condition, CMK key policy, collector limited to cost keys, no inbound path to the tasks except the ALB | 4R.2 CDK assertions (policy present, principal list exact, data-plane actions only) |
| T30 | Elevation: a stolen or unattended `internal-admin` session, or a forged same-site request riding it, grants or revokes a global role | *Recent authentication* (D28): 15-minute `authTime`, step-up by a fresh credential, same-origin check first, the UI never replays a write; `role.grant`/`role.revoke` alarm | R4 (unit `hasRecentAuth` boundaries; role-grant routes fresh / stale / missing per method; order against `401`, `FORBIDDEN`, cross-origin and `400`) |
| T31 | Tampering: the client sets or refreshes `authTime` | Set only in the sign-in branch of the `jwt` callback; the `update` payload never merged; encrypted JWT | R4 (`update` with `authTime` leaves it unchanged; non-sign-in calls keep it) |
| T32 | Spoofing: a step-up satisfied by an existing Entra SSO session, or by stripping `prompt`/`max_age` from the query | Only the verified ID token's `auth_time` counts, never the request parameters or the callback time; missing claim → step-up needed | R4 (Entra sign-in with an old, missing or non-integer `auth_time` gives no recent auth) |
| T33 | Elevation / denial: two concurrent removals leave no `internal-admin` (lockout) | One transaction with a `ConditionCheck` on another enabled admin's items (*Enforcement* item 8, D32) | R4 (concurrent revokes and disables of the last two admins: at least one `409`, an admin remains) |
| T34 | Spoofing: a stolen or left-open password session survives a password change, reset, disable or delete | `credentialVersion` checked per request, uncached; incremented with the change; only the changing session gets the new version, only from the server (D29) | R4 (old version → `401`; changing session stays signed in; `update` cannot raise the version beyond the committed value) |
| T35 | Elevation: `config.yaml` used as a privilege path — granting a role, naming an admin, widening the LiteLLM gateway or disabling a sign-in protection (added 2026-11-17, unit CFG) | Strict `AppConfigSchema` with no authorization, identity-provider or dev-login branch; operations accept `enabled: false` only (Q1, Q2); the file's "never" list (System Architecture — *Configuration file*) | CFG schema tests: each authorization key, `enabled: true`, an unknown key → rejected and the server does not start |
| T36 | Information disclosure: a secret baked into an image layer through the config file (added 2026-11-17, unit CFG) | Secret-shaped keys rejected by the schema; secrets stay in SSM/env (Rule 50.6); gitleaks scans the checked-in file | CFG schema test (secret-shaped key → rejected, message names the path, never the value); gitleaks green on `config/config.yaml` |
| T37 | Repudiation / tampering: silent drift — an operator cannot tell a file-set value from a stored one (added 2026-11-17, unit CFG) | Every effective value shows its source (`ui` \| `file` \| `spec`) and a "Set in config.yaml" badge; startup emits the file-set key paths (names only, never values) through OpenTelemetry | CFG component test (badge and disabled control on a file-set setting); loader test (key paths listed, no values) |
| T38 | Denial of service / tampering: parser attacks on the YAML file (alias expansion, custom tags, merge keys, duplicate keys, oversize file) (added 2026-11-17, unit CFG) | `yaml` with the core schema, no custom tags, no merge keys, no anchors or aliases, duplicate keys an error, 64 KiB cap before parsing | CFG loader tests (each construct and an oversize file → start refused) |
| T39 | Tampering: a stale or crafted browser write changes a file-locked setting (added 2026-11-17, unit CFG) | The server refuses the write with `409 CONFIG_FILE_LOCKED` after `401`/`403`/`400`, before any DynamoDB write, with one `denied` audit; the UI's disabled control is not the control | CFG route test (`PUT /api/litellm/toggles` naming a file-set operation → `409`, item unchanged, one `denied` record) |
| T40 | Elevation: a cookie of ours reaches, or one of the other application's collides with, a session on a shared host (added 2026-11-17, unit BP) | With a prefix every cookie has `Path=<prefix>` and an app-specific `llm-lens.*` name, `__Secure-` when https, never `__Host-` (BP-D8, BP-D12); without a prefix cookies are unchanged | BP T8 (every `Set-Cookie` has `Path=<prefix>` and an `llm-lens.` name; none without a prefix); BP e2e (forged session cookie added with `domain` + `path`) |
| T41 | Redirect: an open redirect out of the prefix or the host through `redirectTo`, `callbackUrl` or the step-up return path (added 2026-11-17, unit BP) | The custom `redirect` callback accepts only same-origin URLs inside the prefix, else `<prefix>/dashboard` (BP-D11); `pages.*` carry the prefix | BP T7 (sign-in lands on `<prefix>/dashboard`, sign-out on `<prefix>/sign-in`, step-up and callback stay inside the prefix; an outside path, another origin and `/llm-lens-other` are refused) |
| T42 | Spoofing / disclosure: a password setup link leaves the prefix or trusts a forged host (added 2026-11-17, unit BP) | `setupLink()` builds `https://<request Host><prefix>/account/setup#<token>`; the token stays in the fragment (T24) | BP T4 (prefix present, request `Host` still used) |
| T43 | Bypass: an unauthenticated API call under the prefix is redirected to an unprefixed page instead of the JSON `401` (added 2026-11-17, unit BP) | `authorized` strips the prefix itself and returns an explicit prefixed sign-in redirect for pages; API paths keep the `401` JSON shape (BP-D10) | BP T6 (API route `401` JSON; page redirect to `<prefix>/sign-in`; with and without `AUTH_URL`) |
| T-MI1 | Disclosure: a wrong LiteLLM user link shows one person another person's LiteLLM spend and key metadata (management improvements D16, 2026-11-17) — more likely now that org-admin may link | Verified canonical email for a match; approval click in a dialog naming both sides; a required reason for a manual link; one-to-one `LiteLLMUserClaim`; no self-link; privileged targets refused; admin and org-admin only; audited with the reason. *Amended 2026-11-18 (user):* the LiteLLM user sync links only on an exact Entra id or case-folded email equality, skips both sides of a duplicate, and is covered by T-SY1 and T-SY6 | M3: org-admin and admin may link, auditor and lead `403`; own `oid` `403` with one `denied`; no automatic link outside the LiteLLM user sync; match with another email `409`; manual without reason `400`; duplicate `409`; a `proxy_admin`, `proxy_admin_viewer` or service-user target `409 PRIVILEGED_TARGET` with no link written (*amended 2026-12-09, LK-D1:* except a `proxy_admin` or `proxy_admin_viewer` target in `match` mode with the identity's email, which links); the audit record carries the mode, both ids and the reason (manual) for set and remove; usage aliases stay admin-only |
| T-MI2 | Elevation: the team lead sign-in (D14; was "dev lead sign-in", renamed at the user's direction, 2026-11-18) exists outside dev, or a typed value supplies a scope or role | The option is part of the dev login: env-rejected in `prod` and with Entra configured (T7); the scope comes only from the stored identity's admin-scope item, per request | M3: the option signs in with the stored scope and none from typed text; refused in `prod` and with Entra configured |
| T-MI3 | Tampering: a created app team takes a registry team's id or name, inheriting its members, scopes or spend (D5) | Server-generated `appteam-<uuid>` id; the registry refuses the reserved prefix; name claim and registry name check (`409`), both ways: the account routes refuse a created team's name (`409`) | M2: id never equals a registry team; duplicate name `409` (against created and registry teams); body id refused (`400`, strict body; agent decision, 2026-11-18, M2 build — stronger than "ignored"); `POST /api/accounts` and `PATCH /api/accounts/[id]` with a created team's name `409`, no write |
| T-MI4 | Disclosure: Team usage shows a lead another team's spend (D7) | `teamUsage` and the team list come from `resolveScope` per request; a team outside the scope is the missing-page `404`; only a global reader gets every team (MI-D7, coordinator decision) | M2: leak test (a lead sees only teams in scope; another team's id `404`); a global reader without a scope sees every team; a user with no scope `404` |
| T-SY1 | Disclosure: the sync links a person to another person's LiteLLM user (units SYNC1, SYNC2; user, 2026-11-18) | Entra id, then exact verified canonical email, one function shared with the `match` mode; the two keys disagreeing links nothing; duplicates, claimed, privileged and service users refused on both sides; one-to-one claim; never overwritten; `mode: "sync"` and the matched key in the audit record; the link can be removed by hand | SYNC1: case differs → linked; prefix, suffix, other domain, display name → not; the keys disagree → `ambiguous-identity`; duplicates skipped; privileged and service user skipped with no claim; `claimed` and `identity-linked-elsewhere` not overwritten |
| T-SY2 | Elevation: the sync gives a role, a lead or an admin scope | It writes only links, pending links and member affiliations; a structure test forbids the role-grant, admin-scope and password-user writes in the sync modules | SYNC1: a LiteLLM team `admin` is a member; no grant or scope exists after a run |
| T-SY3 | Elevation: the sync puts a person in a team it should not | Only linked teams that exist in LiteLLM and in the directory; one candidate team only; never moved; additive | SYNC1: unlinked, missing and unknown teams → none; two candidates → `multiple-teams`; elsewhere → `other-team`; SSO-sourced untouched; nothing removed |
| T-SY4 | Elevation: a caller uses the sync on themselves | The caller's own identity is skipped for the link and the membership | SYNC1: `own-identity` on both |
| T-SY5 | Tampering: a stale or repeated apply writes what the caller did not see | `planHash` recomputed at apply; the lease, renewed and checked | SYNC1: another hash → `409 PLAN_CHANGED`, nothing written; lease held → `409 SYNC_RUNNING`; two applies at once → one wins |
| T-SY6 | Spoofing: a pending link binds to the wrong sign-in, or outlives its reason | The Joiner rule's conditions; no LiteLLM call at sign-in; removal only after `getUser` confirms, capped; removal by hand; stale after 30 days; never overwrites | SYNC1: binds on the UPN or the `oid`; not for a guest, another tenant or an `email` claim alone; both placeholder keys; no LiteLLM call at sign-in; an identity with another link keeps it; a now-privileged target is removed by the next run |
| T-SY7 | Denial: the sync overloads LiteLLM or the request, or removes people in bulk on a LiteLLM fault | 80 pages, 2,000 identities, 5 concurrent reads, 500 changes per apply, one run at a time; a truncated plan is not applied; removals confirmed and capped | SYNC1: page 81 is not read and `truncated` is set, the POST is `409 PLAN_TRUNCATED` and writes nothing; LiteLLM unavailable → error, no write; 21 removals → none removed |
| T-SY8 | Elevation: the scheduled run is a way into the account or the data | The scheduler role may only run that task definition and pass its two roles to `ecs-tasks`; no endpoint; no secret in the command or the logs; the toggle is read at run time; a failure alarms | SYNC2: the CDK assertions; the job's unit and integration tests |
| T-SY9 | Disclosure: the preview shows LiteLLM users to someone who may not see them | `internal-admin` and `internal-org-admin` only; `no-store` | SYNC1: lead, user and auditor `403`; the auditor reads the pending list only |
| T-SY11 | Tampering: the sync changes or removes something in LiteLLM (user, 2026-11-18: "It should not remove users from litellm") | The sync's module graph imports only `searchUsers`, `getTeam` and `getUser` from the gateway; the scheduled job adds no other call | Structure test on the imports; the fake LiteLLM records zero write calls in every sync test |
| T-SY12 | Elevation: the schedule places people more freely than a person would | The scheduled run uses the same function and rules as Apply: exactly one candidate team, never two or more, never a move, never a lead, never an SSO-sourced membership | SYNC1: the S4 cases with actor `system` and trigger `schedule`. SYNC2: the job calls the one function with no extra option |
| T-US1 | Disclosure: the user page aggregates one person's access (roles, links, sign-in reference) and shows a reader more than Settings would (unit US2, 2026-11-23) | One read for the three global readers only; each block follows the capability that guards it in Settings, except the org-admin read of global roles and usage identities that the user decided for this page (D-US11, 2026-11-23; read only); the SSO reference stays absent for an org-admin (D-US12), and an absent block is absent from the response, not hidden in the page; no credential, hash, secret, lockout state or tenant id in any body; every write goes to its existing route with its own check; no own-role or own-link edit | US2: admin, org-admin, auditor `200`, lead and user `403`, unknown `oid` `404`; an org-admin body has the global roles and usage identities and no SSO reference, and the write routes behind them answer an org-admin `403`; no hash, secret, lockout or tenant id for any role; own page offers no role or link write; no LiteLLM user or member add or remove (zero calls on the fake) |

**Budget reset requests (unit M4; added 2026-11-17).** Each item has its
test in the M4 Verify list (implementation-phases — *M4*).

| # | Threat | Mitigation | Test (unit) |
|---|---|---|---|
| BR1 | Elevation: a request or a notification widens who may reset (a notified person, or the request itself, is taken as permission) | Approve and deny are the `member` matrix write of the reset routes; recipients are never read for authorization | M4 slice A role × operation matrix, including a recipient who lost scope (`404`, no LiteLLM call) |
| BR2 | Elevation: self-approval — a Lead, org-admin or Admin approves their own request | `requesterOid === session oid` → `403 FORBIDDEN` with one `denied` record, before any LiteLLM call | M4 slice A (each deciding role on its own request) |
| BR3 | Tampering: replay or double approval resets twice | Conditional `open → approving` with `version`; the loser gets `409 CONFLICT` | M4 slice A (two concurrent approvals: one `reset_spend` call, one ledger item, one `409`) |
| BR4 | Elevation: a decision after the decider's scope, the requester's membership, the team link or a toggle changed | Every check re-runs at the decision from uncached authorization data (Rule 60.10) | M4 slice A (each of the four changed between request and decision) |
| BR5 | Disclosure: probing request ids or notification ids of another team or person | Out-of-scope and missing requests give the same `404` body; notification keys are built from the session `oid`, so a foreign id is never read or changed | M4 slice A (foreign request id → identical `404`; foreign notification id → unchanged and not listed) |
| BR6 | Denial / nuisance: request spam; an expired request revived and approved | One open request per person per team (claim item), 7-day expiry, 280-character reason; the ledger and the count are the record (no limit on approved resets, user Q5). A claim owned by another request counts as released on expiry, and `beginApproval` requires `requestExpiresAt > now` (LiteLLM spec MG-D12a, amended 2026-11-18) | M4 slice A (second open request → `409`; after expiry a new one is accepted; R1 expires unread, R2 is created: R1 reads `expired`, the open list holds only R2, approving R1 → `409` with no `reset_spend` call) |
| BR7 | Injection: the request reason as stored text (markup in the bell, the Team page, the dialog or an audit view) | Zod: plain text, 1–280 characters, control characters rejected; rendered as React text only, never as HTML, a URL or a `mailto:`; not copied into notifications or audit records | M4 slice A (a reason with `<script>` and `<img onerror>` renders literally; 281 characters → `400`) |
| BR8 | Disclosure: a notification shows a request after its recipient lost access | A notification stores ids only; the list joins the request and shows details and buttons only while the caller may still read and decide it | M4 slice A (recipient loses scope → the item shows no name, reason or buttons) |
| BR9 | Integrity: a LiteLLM failure is reported as approved | `approving → open` on failure, the reset audited `failed`, no notification, no ledger item | M4 slice A (fake LiteLLM `500`: request open, no notification, no ledger) |
| T-INV1 | Spoofing: binding the wrong person to an invite (unit INV1) | Server-computed candidates only (UPN, guest UPN, stored email of signed-in, unaffiliated identities in the configured tenant); the key-against-UPN/email mismatch shown before confirming; required reason (superseded 2026-11-27 by *Approve, a confirmation*, unit TM2: a confirmation with an optional reason); audited | INV1 (from 2026-12-01, unit AP1: or a `local:` identity by its sign-in email; and, with nobody matching, a person without a sign-in, T-AP1–T-AP5): an `oid` outside the candidate set (for a lead) `404` with one `denied` record, or outside the tenant `404`; no tenant configured → no candidates; no free-text target in the body schema; the audit carries the key, the `oid` and the reason |
| T-INV2 | Elevation: the invitee accepts their own invite | target `oid` = session `oid` `403` | INV1: self-accept `403`, no write |
| T-INV3 | Elevation: an invite binds a privileged identity | a target with a global role (claims ∪ grants) `409 PRIVILEGED_TARGET` | INV1: an `internal-admin`-granted target `409`, no write |
| T-INV4 | Tampering: a stale or replayed accept binds twice | conditional delete on the pending `version`; affiliation written only if none | INV1: a second accept `409 CONFLICT`; two concurrent accepts bind once, the other `409`; one affiliation, one audit |
| T-INV5 | Disclosure / elevation: a lead accepts for a team outside its scope, or probes keys | the matrix row; out-of-scope team or unknown key the same `404` | INV1: a lead of another team `404`, same body as a missing key |
| T-INV6 | Tampering: accept overrides SSO-managed membership | `409 MANAGED_BY_SSO`; `409 ALREADY_AFFILIATED` | INV1: both, no write |
| T-IV1 | Tampering: a client sends a target the server did not offer (unit INV2) | The accept route recomputes the target: for a lead the `oid` must be a server candidate, for `internal-admin` and `internal-org-admin` an unaffiliated identity in the tenant; otherwise `404` (INV1's check order, unchanged) | INV2: from the new entry points, a preselected `oid` outside the set is `404` with one `denied` record |
| T-IV2 | Spoofing: an unverified LiteLLM email selects the wrong person (unit INV2) | Preselection needs a UPN match or the LiteLLM link; the email alone is shown, never selected | INV2: unit and component tests |
| T-IV3 | Disclosure: a lead learns about people or teams outside scope (unit INV2) | States and candidates only for teams in scope; `?q=` stays (superseded 2026-11-27 by *Approve, a confirmation*, unit TM2: the candidates search was removed) `internal-admin` and `internal-org-admin` only | INV2: route tests |
| T-IV4 | Elevation: the wider entry points weaken INV1's refusals (unit INV2) | Same route; own invite `403`, global-role target `409`, already in a team `409`, stale version `409` | INV2: INV1's route tests, unchanged |
| T-IV5 | Disclosure: a reader sees who is invited (unit INV2) | The state is returned to member writers only | INV2: route test |
| T-IV6 | Elevation: a caller places a person in a team outside their scope from the Users page (unit INV2) | The picker is a convenience; the add-member route refuses a team outside the caller's scope with the same `404` as a missing team and one `denied` record (D17, T22); a caller without the permission gets `403` before parsing (route contract) | INV2: the existing route test; component test |
| T-IV7 | Tampering: placing a person changes LiteLLM (unit INV2) | **Invite**, **Add to team** and **Approve and add** (superseded 2026-11-27 by *Approve, a confirmation*, unit TM2: **Approve**) use the app-team routes, which import nothing from `lib/litellm` | INV2: zero calls on the fake LiteLLM; a structure test on the imports |
| T-LW1 | Tampering: with SSO, the dashboard creates LiteLLM users that sign-in would create, or duplicates them (unit LW1, 2026-11-18) | The gate refuses `createUser` when SSO is enabled, before any LiteLLM call | Gate and route tests; zero LiteLLM calls |
| BR10 | Disclosure: reset counts and amounts reveal another person's or another team's usage | One scoped read, filtered after the read; per-member figures only with the per-user approval in `prod`; visibility rules apply | M4 slice B leak tests (a user never sees another person's, a Lead never another team's; only team totals before the approval) |
| T-R4-1 | Elevation: Approve binds an invite to the wrong person | The target is only ever a server-computed candidate, for every role; self-accept and privileged targets refused | TM2: T-TM2 |
| T-R4-2 | Elevation: an identity written before sign-in gains access | The record grants nothing; the id is server-generated; creation needs `internal-admin` and recent authentication | UP2: T-UP10 |
| T-R4-3 | Spoofing: the step-up return path is steered by the request | The fixed table only | UP2: T-UP12 |
| T-R4-4 | Disclosure: the audit search returns snapshot fields or reads without bound | Named fields only; 2,000 records and 31 days per request; the view audited | AD1: T-AD1, T-AD2 |
| T-R4-5 | Tampering / denial: a team is deleted with people in it, or by a Lead | The two roles; empty teams only; the no-orphan rule | TD1: T-TD1–T-TD3 |
| T-AP-T1 | Spoofing: a caller forces a second person for a key that names an existing one | The server recomputes the match on every `withoutSignIn` request; `409`, nothing written | T-AP3 |
| T-AP-T2 | Elevation: another Entra person inherits the membership | D25: tenant and UPN equality on a reserved `expectedUpn`; never the `email` claim or a guest UPN; one reservation per UPN | T-AP5 |
| T-AP-T3 | Elevation: the record is used to sign in | No credential is written; the status is not `enabled`; a setup link needs an `internal-admin` and recent authentication | T-AP6, T-AP9 |
| T-AP-T4 | Tampering: a replay or two approves at once create two people | Conditional delete on the pending `version`; `attribute_not_exists` on the record, the reservation and the identity | T-AP4 |
| T-AP-T5 | Elevation or disclosure: a lead approves a person who is not theirs, and nobody has signed in to say otherwise; the person's LiteLLM spend then shows under the team and falls under its resets | **Accepted by the user (2026-12-01, direction and Q-AP-1).** One team per person; the first invite wins (`409 ALREADY_INVITED`, `409 ALREADY_AFFILIATED`); one audit record naming the approver and the key; Move and Remove by the administrators; the access review lists people without a sign-in | T-AP1 (audit), *Residual risks* |
| T-APH-T1 | Disclosure: a refusal tells a lead who holds an address (unit AP2) | The sentences and the denied record name nobody | T-APH-6 |
| T-APH-T2 | Elevation: the restore gives a sign-in to a record that had none, or changes one (unit AP2) | The restore writes only the identity record; credential fields are untouched | T-APH-3 |
| T-APH-T3 | Tampering: the client names a user record's id it was not offered (unit AP2) | The server computes the matches again; an id outside them is the `404` of T-AP2 | T-APH-4 |
| T-DP-T1 | Elevation: a new department takes the id of a vanished one and inherits its lead, visibility entry or group mapping (unit DP1) | `reservedIds` (DP-D3) | DP1: T-DP6, T-DP7 |
| T-DP-T2 | Elevation: a lead, member or auditor makes a department through the body (unit DP1) | The routes' role check, `403` before parsing (DP-D5) | DP1: T-DP4 |
| T-DP-T3 | Tampering: a name that differs only in case, spacing or Unicode form makes a second department (unit DP1) | One normalisation and one id function (DP-D2) | DP1: T-DP2 |

## Residual risks

- **A member approved without a sign-in (unit AP1, 2026-12-01).** A member approved without a sign-in is identified only by the email a lead or an administrator typed (T-AP-T5).

- **Orphan after long index lag (unit TD1, 2026-12-01; coordinator ruling
  B2).** The team-delete emptiness check reads global secondary indexes. A
  member or admin write committed just before the delete's mark and still
  not visible in the index after the 10-second settle window (or a clock skew
  beyond it) can leave an affiliation or scope on a deleted team id. Impact
  is low: created team ids are never reused, the item grants nothing on a
  missing team, and it shows as a stale row. Remedy if needed: a per-team
  member count on the team item, checked by the delete. Accepted for v1.

- **Invite candidates read the identity list per dialog open (unit INV1,
  2026-11-18).** The candidate and directory reads scan the identities
  (O(directory), at most 10 rows returned) each time the accept dialog
  opens. Accepted for v1: accepts are rare, manual and limited to
  managers; a key-indexed lookup is the fix if the directory grows large.

- **Budget reset stuck in `approving` (unit M4, MG-D12a; added 2026-11-17):** if the process stops after LiteLLM reset the spend and before the ledger transaction, the request stays `approving`, the reset is in LiteLLM's records and the dashboard audit has no `success` record for it. It is not reopened automatically (a second approval would reset spend accrued since). An Admin resolves it from the Team page list and LiteLLM's own audit. Accepted for v1.
- **Notification fallback recipients (unit M4, MG-D13):** an Entra-only `internal-admin` or `internal-org-admin` who has never signed in has no last-seen role and is not notified when a team has no lead; the request still shows on the Team page. Accepted for v1.
- **TOTP replay window** (closed 2026-11-27, D38: no code is asked for): a TOTP code stays valid for its ±1-step window (about 90 s) and used steps are not recorded, so a code observed in that window could be replayed together with the password. Accepted for v1 (break-glass only, password and lockout still required); recording the last used step on the master identity item is the follow-up.
- **Master user before 4R.2:** R1 emits only id-only telemetry for master-user sign-ins; the persistent audit record and alarm arrive in 4R.2. Do not set `masterUsername` in `prod` before 4R.2 is deployed.
- `dynamodb:LeadingKeys` cannot separate `AccountMeta` (`ACCT#…/META`) from
  rollups (`ACCT#…/DAILY#…`), so the task role can technically write rollup
  items. Accepted for v1 (the shared contract's `ACCOUNT#` is the Data
  Model's `ACCT#`); a key change would be a Data Model amendment.
- `/api/health` is unauthenticated — the one documented exception to Rule
  10.3, allowed by a structural test.
- The master user is a password credential in production; its controls and
  custody (above) are the mitigation.
- **Password users are password credentials in production** (D20), possibly
  for months before SSO. Mitigations: T23–T28, the
  VPN-only reach and the D24 switch. A regular user is protected
  by the password alone; accepted, because they see only their own data and
  what their team visibility allows. No self-service reset (no email
  service): a forgotten password needs an `internal-admin`.
- **A password alone protects a password user**, including one with a role
  above `internal-viewer` (D38, the user's decision, 2026-11-27). Limits:
  the lockout, the rate limit, the password rules; SSO, once enabled,
  replaces password sign-in for bound users.
- **A password alone protects the break-glass master user**, the one
  account that can grant `internal-admin` (D38, the user's decision,
  2026-11-27). Limits: the hash lives only in SSM under custody, the
  lockout, the 1-hour session, the audit record and alarm on every master
  sign-in and failure, VPN-only reach.
- **Lockout as denial of service:** anyone on the VPN can repeatedly lock the
  master user. Mitigations: lockout per username with an alarm on every
  lockout, reach limited to the VPN, Entra `internal-admin` holders remain
  the primary path, and the runbook covers investigating the source.
  Accepted for v1.
- **Setup-link preview without a session** (accepted, user, 2026-11-15): the setup page's `previewPasswordSetupLink` Server Action
  reads what the link is for (the email shown at setup, T25) before any
  session exists. It is read-only and needs the 256-bit token.
- **Stolen copy of the changing session's token** (D29; recorded 2026-11-15):
  the session that changes its own password adopts the new `credentialVersion`
  through the `selfChangeSignedInAt` marker, which matches that session's
  `signedInAt`. A copy of that same token (same `signedInAt`) taken before the
  change is therefore adopted too and survives the change; every other
  session ends. Mitigations: the 8 h cap, VPN-only reach, and an admin reset
  or disable, which clears the marker.
- **LiteLLM user links written before the claim item (management
  improvements D16, 2026-11-17).** Links stored before unit M3 have no
  `LiteLLMUserClaim`; the first write after M3 that touches such a link adds
  its claim, and until then a duplicate written before M3 is not refused.
  Mitigation: the access review lists each identity's LiteLLM link, so a
  duplicate is visible; v1 has few links (local and pre-SSO).
