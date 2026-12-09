# Git hooks guide

Source of truth for the project's local git hook strategy. Covers the current
simulator pre-push hook and the Phase 1 Husky setup that supersedes it.

## Overview

The project uses two hook mechanisms at different points in its lifecycle:

| Phase | Mechanism | Scope |
|---|---|---|
| Now (pre-Phase 1) | Shell script in `tools/bedrock-simulator/.hooks/` | Simulator only |
| Phase 1+ | Husky (`core.hooksPath=.husky/_`) | Entire repo |

When Phase 1 wires up Husky, it sets `core.hooksPath=.husky/_`. This bypasses
`.git/hooks/` entirely — the simulator's installed hook becomes inactive and
should be removed with `pnpm hooks:uninstall`.

---

## Current state — simulator pre-push hook

**File:** `tools/bedrock-simulator/.hooks/pre-push`

Triggers on `git push` when any commit in the push touches `tools/bedrock-simulator/`.
A push that only touches other paths exits immediately without running anything.

**What it runs:**

1. `pnpm typecheck` — `tsc --noEmit`; fails fast before any I/O.
2. `pnpm test` — Vitest unit suite; mocked, no network, runs in seconds.
3. Dependency health — **warn-only**, never blocks the push: `pnpm outdated`
   (behind latest), `pnpm audit` (known vulnerabilities), and
   `pnpm dedupe --check` (duplicate versions). Enforcement lives in CI — the
   `bedrock-simulator build` gate **fails** on any vulnerability, and
   `bedrock-simulator deps` is an on-demand full report (see
   [`.github/ACTIONS.md`](../../.github/ACTIONS.md)). These three steps reach the
   network; offline they print a warning and the push still proceeds.
4. Secret scan — gitleaks (see *Secret detection*); skipped with a notice when
   gitleaks is not installed.

**Install / remove** (run from `tools/bedrock-simulator/`):

```bash
pnpm hooks:install    # copies .hooks/pre-push → .git/hooks/pre-push
pnpm hooks:uninstall  # removes .git/hooks/pre-push
```

**Why pre-push, not pre-commit:** The full test suite on every commit adds
friction to small WIP commits. Pre-push is the right gate — it runs once per
push, before anything reaches the remote.

---

## Secret detection

[gitleaks](https://github.com/gitleaks/gitleaks) is the project's **only** secret
scanner (issue #90, decided 2026-12-09). It scans for credential patterns,
high-entropy strings and known secret formats with its default ruleset, plus the
project rules in the repo-root [`.gitleaks.toml`](../../.gitleaks.toml): the
`aws-account-id` rule (Rule 50.9) and the allowlist of public example values.
Every scanner below reads that one file, so an exclusion is added once.

| Where | Command | Scope | Blocks |
|---|---|---|---|
| `.husky/pre-commit` | `gitleaks git --pre-commit --staged --redact --verbose --no-banner` | staged changes | the commit |
| `.husky/pre-push` | `gitleaks git --redact --no-banner --log-opts="<range>"` | commits being pushed | the push |
| `tools/bedrock-simulator/.hooks/pre-push` (legacy, inactive under Husky) | same as `.husky/pre-push` | commits being pushed | the push |
| CI — `quality` job of `llm-usage-lens-build.yml` | `gitleaks/gitleaks-action` (pinned by SHA) | the push or the PR's commits | the build |

The pre-commit command is the one gitleaks ships in its own
[`.pre-commit-hooks.yaml`](https://github.com/gitleaks/gitleaks/blob/master/.pre-commit-hooks.yaml).
`gitleaks protect` and `gitleaks detect` are deprecated since gitleaks 8.19 and
are not used. `--redact` keeps a found secret out of the terminal and logs
(Rule 50.6).

**Install.** The devcontainer installs a pinned gitleaks release, checked
against the release's checksums file (`.devcontainer/Dockerfile`,
`GITLEAKS_VERSION`). Elsewhere: `brew install gitleaks`, or a binary from the
[releases page](https://github.com/gitleaks/gitleaks/releases). Debian's packaged
gitleaks is too old for `gitleaks git --staged` (it needs 8.19 or later).

**When gitleaks is missing** the hooks print a notice and skip the scan; CI's
gitleaks job still blocks the push or PR (agent decision, issue #90). The grep
fallback that used to stand in for it, and the simulator hook's separate
account-ID grep, were removed: they caught a handful of patterns, missed most
secrets, and duplicated rules that `.gitleaks.toml` already holds.

**AI reviewers do not scan for secrets.** The Claude review prompts
(`claude-pr-review.yml`, `claude-code-review.yml`) leave committed secrets to
gitleaks and keep the code-level checks of Rule 50: static AWS credentials in
code, and secrets in logs or telemetry.

**A false positive** is fixed in `.gitleaks.toml` with an anchored allowlist
regex for that exact value, never a whole file or path; a `gitleaks:allow`
comment on the line is the last resort, and the commit says why.

---

## Phase 1 — Husky setup

Phase 1 establishes the full hook suite for the dashboard monorepo. The simulator
checks are folded into the repo-wide hooks at this point.

### Prerequisites

```bash
pnpm add -D husky @commitlint/cli @commitlint/config-conventional lint-staged
brew install gitleaks
```

### Hook inventory

#### `.husky/pre-commit`

Runs on every `git commit`. Fast — operates only on staged files.

```sh
#!/usr/bin/env sh
. "$(dirname "$0")/_/husky.sh"

# Scan staged changes for secrets before they enter commit history
# (the live hook skips with a notice when gitleaks is missing; see Secret detection).
gitleaks git --pre-commit --staged --redact --verbose --no-banner

# Lint and format staged dashboard files.
pnpm exec lint-staged
```

`lint-staged` config in `package.json`:

```json
{
  "lint-staged": {
    "apps/dashboard/**/*.{ts,tsx}": ["eslint --fix", "prettier --write"],
    "apps/dashboard/**/*.{json,css,md}": ["prettier --write"],
    "packages/**/*.{ts,tsx}": ["eslint --fix", "prettier --write"]
  }
}
```

> The simulator is excluded from lint-staged — it is not in the pnpm workspace
> and has its own ESLint/Prettier config.

#### `.husky/commit-msg`

Enforces Conventional Commits on every commit message (Rule 31).

```sh
#!/usr/bin/env sh
. "$(dirname "$0")/_/husky.sh"

pnpm exec commitlint --edit "$1"
```

`commitlint.config.cjs`:

```js
module.exports = {
  extends: ["@commitlint/config-conventional"],
};
```

Project types (Rule 31): `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`. The hook itself enforces the conventional preset, which also accepts `build`, `revert` and `style`.

#### `.husky/pre-push`

Runs once per push. Heavier checks that are too slow for pre-commit.

```sh
REPO_ROOT="$(git rev-parse --show-toplevel)"
ZERO=$(git hash-object --stdin </dev/null | tr '[0-9a-f]' '0')
RANGES=""

while IFS=" " read -r local_ref local_oid remote_ref remote_oid; do
  [ "$local_oid" = "$ZERO" ] && continue
  if [ "$remote_oid" = "$ZERO" ]; then
    RANGES="$RANGES $local_oid"
  else
    RANGES="$RANGES $remote_oid..$local_oid"
  fi
done

[ -z "$RANGES" ] && exit 0

# Dashboard workspace: type-check + test suite when apps/, packages/ or scripts/ change.
# shellcheck disable=SC2086
if git diff --name-only $RANGES 2>/dev/null | grep -qE "^apps/|^packages/|^scripts/|^infra/|^tsconfig.scripts.json$"; then
  echo "→ dashboard: typecheck"
  (cd "$REPO_ROOT" && pnpm typecheck)
  # Unit and infra (CDK) projects only: integration tests need DynamoDB Local,
  # so they run in CI and via `pnpm test`.
  echo "→ dashboard: unit + infra tests (integration tests run in CI and via pnpm test)"
  (cd "$REPO_ROOT" && pnpm exec vitest run --project unit --project infra --passWithNoTests)
fi

# Simulator: typecheck + tests (mirrors tools/bedrock-simulator/.hooks/pre-push).
# shellcheck disable=SC2086
if git diff --name-only $RANGES 2>/dev/null | grep -q "^tools/bedrock-simulator/"; then
  echo "→ bedrock-simulator: typecheck"
  (cd "$REPO_ROOT/tools/bedrock-simulator" && pnpm typecheck)
  echo "→ bedrock-simulator: tests"
  (cd "$REPO_ROOT/tools/bedrock-simulator" && pnpm test)
fi

# Secret scan with gitleaks — commits being pushed only, not full history.
echo "→ secret scan"
if command -v gitleaks >/dev/null 2>&1; then
  # shellcheck disable=SC2086
  for range in $RANGES; do
    (cd "$REPO_ROOT" && gitleaks git --redact --no-banner --log-opts="$range")
  done
else
  echo "  gitleaks not installed; secret scan skipped (CI enforces)."
  echo "  Install: https://github.com/gitleaks/gitleaks#installing (the devcontainer has it)."
fi

echo "→ all checks passed"
```

### Installation (Phase 1 task)

```bash
# From repo root
pnpm exec husky init           # creates .husky/ and sets core.hooksPath

# Copy the three hook files above into .husky/
# Then make them executable:
chmod +x .husky/pre-commit .husky/commit-msg .husky/pre-push

# Remove the simulator's temporary hook — it is now inactive anyway
# because core.hooksPath points to .husky/, but clean it up explicitly:
(cd tools/bedrock-simulator && pnpm hooks:uninstall)
```

Husky's `prepare` script (`"prepare": "husky"` in root `package.json`) re-installs
hooks automatically for every contributor who runs `pnpm install`.

### Never bypass

`.claude/settings.json` denies `git commit --no-verify` (Rule 50.5). Do not run
`--no-verify` manually either — fix the failing check instead.

---

## Lifecycle summary

```
Today                   Phase 1                     Phase 1+
─────────────────────   ─────────────────────────   ──────────────────────
.git/hooks/pre-push     Husky sets                  .husky/pre-push
  (simulator only)      core.hooksPath=.husky       (dashboard + simulator
  ← installed via       .git/hooks/ bypassed ─────► + secret scan)
  pnpm hooks:install    pnpm hooks:uninstall run
```
