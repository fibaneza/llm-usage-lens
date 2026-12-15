# LLM Usage Lens

[![llm-usage-lens: ci - build](https://github.com/fibaneza/llm-usage-lens/actions/workflows/llm-usage-lens-build.yml/badge.svg?branch=main)](https://github.com/fibaneza/llm-usage-lens/actions/workflows/llm-usage-lens-build.yml)

Enterprise observability dashboard and serverless collector for **Amazon Bedrock** and **LiteLLM** cost, usage, and attribution. Built as a pnpm monorepo with Next.js 16, DynamoDB, OpenTelemetry, and AWS CDK.

See [CLAUDE.md](CLAUDE.md) for project conventions, [ONBOARDING.md](ONBOARDING.md) for contributor setup, and [docs/specs/](docs/specs/) for the source-of-truth specs.

**Status (2026-12-15):** the dashboard (Phases 1–4, access control, LiteLLM administration and Phase 5 apart from its close-out; see Implementation Phases) is built and developed against DynamoDB Local with seed data. The Lambda collector's code is built (`apps/collector`, units CL1–CL6) and its source adapters are built against data captured from a sandbox account and can run locally against one ([local run](docs/guides/collector-local-run.md)); its `CollectorStack` synthesises but is not deployed — deploying is the operator's step ([collector deployment](docs/guides/collector-deployment.md)). The task and Verify checkboxes in [Implementation Phases](docs/specs/2026-05-15-implementation-phases.md) are the record of what has landed.

---

## Features

- **Multi-dimensional Attribution:** Track LLM spend and token consumption across departments, teams, users, services, models, and inference profiles.
- **Enterprise Access Control (RBAC):** Role-based authorization (`internal-admin`, `internal-org-admin`, `internal-team-admin`, `internal-auditor`, `internal-viewer`) with Microsoft Entra ID SSO integration and local dev authentication outside production.
- **LiteLLM Gateway Integration:** Proxy connection, spend tracking, user/team management, and API key governance alongside native Bedrock usage.
- **Built-in Observability Pipeline:** Self-hosted DevContainer observability stack with OpenTelemetry Collector, Prometheus, Loki, and pre-provisioned Grafana dashboards.
- **Hourly Bedrock collector:** an AWS Lambda (`apps/collector`) that merges CloudWatch tokens, CloudTrail Lake attribution and Cost Explorer cost into daily rollups, with an effective-dated Sydney price table for today's estimate.
- **Infrastructure as Code:** AWS CDK stacks (`FoundationStack`, `DashboardServiceStack`, `CollectorStack`) — the dashboard on ECS Fargate behind an Application Load Balancer (ALB), the collector on Lambda with an hourly schedule.

---

## Monorepo Layout

```
.
├── apps/
│   ├── dashboard/            # Next.js 16 (App Router) analytics dashboard & API routes
│   └── collector/            # Hourly AWS Lambda collector (CloudWatch, CloudTrail Lake, Cost Explorer → DynamoDB)
├── packages/
│   └── shared/               # Shared domain schemas, pricing tables, and normalizers
├── infra/                    # AWS CDK stacks: dashboard platform (ECS Fargate, ALB) and the collector (Lambda, EventBridge)
├── scripts/                  # DynamoDB Local table management and realistic data seeders
├── tools/
│   └── bedrock-simulator/    # Standalone AWS SAM test harness for generating Bedrock traffic (not in the workspace)
├── poc/                      # Isolated proof of concept: the dashboard image on one EC2 instance (not the deployment path)
├── docs/plans/               # Run plans for the guarded, agent-driven build runs
├── docs/                     # Specifications (docs/specs/) and runbooks (docs/guides/)
├── .claude/                  # Claude Code rules, agents, slash commands, and hooks
├── .devcontainer/            # DevContainer configuration, Docker Compose, and OTel/Grafana stack
└── .github/                  # CI, deploy, and review workflows (see .github/ACTIONS.md)
```

The pnpm workspace is `apps/*`, `packages/*`, and `infra`.

---

## Quick Start

### Prerequisites

- **Node.js** 24 (24.22.3 or later 24.x; see `.nvmrc`)
- **pnpm** (enabled via `corepack enable`)
- **Docker** (for DynamoDB Local and local observability stack)

### 1. Install dependencies

```bash
corepack enable
pnpm install
```

### 2. Configure environment variables

Copy the template to `.env.local`:

```bash
cp apps/dashboard/.env.example apps/dashboard/.env.local
```

The template is pre-configured for local development with `APP_ENV=dev`, the local developer login (`AUTH_DEV_LOGIN=true`), and a development `AUTH_SECRET`. Microsoft Entra ID sign-in and AWS credentials are covered in the [auth setup guide](docs/guides/auth-setup.md); the LiteLLM connection in the [LiteLLM runbook](docs/guides/litellm-admin.md).

### 3. Start local data store (DynamoDB Local)

Inside `.devcontainer`:

```bash
docker compose up -d dynamodb-local
```

From the host machine:

```bash
docker compose -f .devcontainer/docker-compose.yml up -d dynamodb-local
```

### 4. Create the table and load seed data

```bash
pnpm db:create-table   # idempotent table creation
pnpm db:seed           # realistic data: departments, teams, users, services (30 days)
```

Other seed variants:
- `pnpm db:seed:empty` — accounts only, resets rollups
- `pnpm db:seed:large` — stress test: 50 accounts x 90 days
- `pnpm db:seed:ranking` — stress test: 100 accounts x 30 days

> **macOS host note:** If the Docker volume's permissions fail on macOS, run an in-memory instance instead:
> ```bash
> docker run -d -p 8000:8000 amazon/dynamodb-local:2.5.4 -jar DynamoDBLocal.jar -inMemory -sharedDb
> ```

### 5. Start the development server

```bash
pnpm dev
```

Visit [http://localhost:3000](http://localhost:3000) and click **Sign in as local developer** (choose a role to test scoped views).

---

## Environment Hierarchy

Dashboard environment variables live in `apps/dashboard/` and follow this precedence (highest priority first):

1. **Process Environment (`process.env`):** Shell variables, CLI overrides (e.g. in `pnpm build:ci`), and container env.
2. **`.env.<NODE_ENV>.local`:** e.g. `.env.development.local` (git-ignored).
3. **`.env.local`:** Personal developer overrides and real secrets (git-ignored).
4. **`.env.<APP_ENV>`:** `.env.dev` or `.env.prod` layered by Next.js based on `APP_ENV`.
5. **`.env.<NODE_ENV>`:** Mode defaults (`.env.development`, `.env.production`).
6. **`.env`:** Base shared local defaults.
7. **Schema Defaults:** Fallbacks validated by `@t3-oss/env-nextjs` in `apps/dashboard/env.ts`.

Organisation settings that are not secrets or deployment wiring (LiteLLM operation defaults, display options, data retention) live in [`apps/dashboard/config/config.yaml`](apps/dashboard/config/config.yaml), loaded once at start and shipped in the image. A key set there wins over the value saved in Settings; `NEXT_PUBLIC_ORG_NAME` is deprecated in favour of `display.orgName`. See [System Architecture — *Configuration file*](docs/specs/2026-05-15-system-architecture.md) and the [operations runbook](docs/guides/operations.md#change-the-configuration-file).

---

## Development Scripts & Testing

| Command | Purpose |
|---|---|
| `pnpm dev` | Starts the Next.js dev server on `http://localhost:3000` |
| `pnpm build` | Compiles the Next.js production build |
| `pnpm build:ci` | Builds with placeholder environment variables for CI validation |
| `pnpm check` | **Full pre-merge gate**, stopping at the first failure: `typecheck`, `lint`, `format:check`, `vitest run`, `build:ci`, then a scan of the built browser bundle for the LiteLLM service key (requires DynamoDB Local) |
| `pnpm typecheck` | Type-checks monorepo packages (`tsc --noEmit`) and root scripts |
| `pnpm lint` | ESLint v9 flat config check |
| `pnpm format:check` | Checks formatting with Prettier (`pnpm format` to auto-fix) |
| `pnpm test:unit` | Runs Vitest unit & component tests (jsdom, no DynamoDB needed) |
| `pnpm test:integration` | Runs the Vitest integration tests (the `integration` and `integration-serial` projects) against DynamoDB Local on `:8000` |
| `pnpm test:infra` | Runs the Vitest CDK stack tests in `infra/` (node) |
| `pnpm test` | Runs every Vitest project (unit, integration, integration-serial, infra, collector) (requires DynamoDB Local) |
| `pnpm test:coverage` | Runs every Vitest project with v8 coverage into `coverage/` (see the [testing guide](docs/guides/testing.md)) |
| `pnpm test:e2e` | Runs headless Playwright end-to-end tests in `apps/dashboard/e2e` |
| `pnpm exec vitest run path/to/file.test.ts` | Runs a single test file |
| `pnpm --filter @llm-usage-lens/infra synth` | `cdk synth` for the platform stacks (needs the CDK context; never deploys) |
| `pnpm prices:generate <offer-file>` | Prints Sydney Bedrock price entries from a downloaded AWS Price List file (`--offer amazon` for Nova); a person confirms the numbers before they are committed |

`pnpm test:e2e` takes a cross-worktree lock (`scripts/e2e-lock.mjs`, a directory `e2e-run.lock` in the git common dir) because every worktree's run shares port 3211 and the `bedrock-usage` table (superseded 2026-12-02 by testing guide — *E2E table* (ET-D1): the e2e table is `bedrock-usage-e2e`; the port is still shared). A second run waits and polls every 15 s. A lock is taken over only when its owner pid is dead or it is older than `E2E_LOCK_STALE_MIN` (default 45). After `E2E_LOCK_WAIT_MIN` (default 60) minutes of waiting it exits with code 75. `E2E_LOCK_OWNER` labels the holder; `E2E_LOCK=off` skips the lock.

### Git Hooks & CI

- **Pre-commit:** Scans staged files with Gitleaks for secrets, then runs `lint-staged` (ESLint `--fix` + Prettier).
- **Commit-msg:** Validates commit message format against Conventional Commits via Commitlint.
- **Pre-push:** Runs `pnpm typecheck` and the Vitest `unit` and `infra` projects when `apps/`, `packages/`, `scripts/`, `infra/` or `tsconfig.scripts.json` change, the simulator's typecheck and tests when `tools/bedrock-simulator/` changes, then a Gitleaks scan of the pushed commits.
- **CI Workflow:** `llm-usage-lens-build.yml` runs on every push to `main` and on every pull request: `quality` (lint, format, typecheck, Gitleaks), `test` (every Vitest project against DynamoDB Local), `build` (`pnpm build:ci`), `e2e` (Playwright on production servers) and `e2e-dev` (the dev-login specs on `next dev`).
- **Deploy:** `llm-usage-lens-deploy.yml` is manual (`workflow_dispatch`) only; deploying is always a user action.

Hooks are never bypassed with `--no-verify`. See [Git Hooks](docs/guides/git-hooks.md) and [.github/ACTIONS.md](.github/ACTIONS.md) for every workflow.

---

## DevContainer & Observability Stack

When developing inside the provided VS Code DevContainer, an integrated observability stack is automatically available:

- **Dashboard:** [http://localhost:3000](http://localhost:3000)
- **Grafana:** [http://localhost:3001](http://localhost:3001) (Pre-configured dashboards; the admin password is in the git-ignored `.devcontainer/grafana/grafana_admin_password.txt`, seeded from `grafana_admin_password.txt.example`)
- **Prometheus:** [http://localhost:9090](http://localhost:9090)
- **Loki:** [http://localhost:3100](http://localhost:3100)
- **OpenTelemetry Collector:** Ports `4317` (gRPC) and `4318` (HTTP)
- **DynamoDB Local:** Port `8000` (on demand)

See [.devcontainer/README.md](.devcontainer/README.md) for pipeline details and telemetry configuration.

---

## Documentation Index

- **Specifications:**
  - [System Architecture](docs/specs/2026-05-15-system-architecture.md)
  - [Data Model & DynamoDB Design](docs/specs/2026-05-15-data-model.md)
  - [Design System (Strata)](docs/specs/2026-05-15-design-system.md)
  - [Implementation Phases](docs/specs/2026-05-15-implementation-phases.md)
  - [Access Control & RBAC](docs/specs/2026-11-10-access-control.md)
  - [LiteLLM Integration](docs/specs/2026-11-10-litellm.md)
  - [ECS Platform & CDK Infrastructure](docs/specs/2026-11-10-platform.md)
  - [App Teams vs LiteLLM Teams](docs/specs/2026-11-17-app-teams.md)
  - [Bedrock Simulator](docs/specs/2026-05-24-bedrock-simulator.md)
- **Runbooks & Guides:**
  - [Learning Path](docs/guides/learning-path.md) — start here if you are new to the project
  - [Testing Guide](docs/guides/testing.md) — test layout, projects, how to run, coverage
  - [Auth Setup (Entra ID & AWS Credentials)](docs/guides/auth-setup.md)
  - [Dashboard Deployment Runbook](docs/guides/dashboard-deployment.md)
  - [Operations Runbook](docs/guides/operations.md)
  - [Collector Infrastructure Runbook](docs/guides/aws-infrastructure.md)
  - [Collector Deployment to a Dev Account](docs/guides/collector-deployment.md)
  - [Collector Local Run Against a Sandbox](docs/guides/collector-local-run.md)
  - [Collector Capture](docs/guides/collector-capture.md)
  - [Identity Linking Test](docs/guides/identity-linking-test.md)
  - [LiteLLM Administration](docs/guides/litellm-admin.md)
  - [Bedrock Simulator Runbook](docs/guides/bedrock-simulator.md)
  - [Git Hooks & Secret Scanning](docs/guides/git-hooks.md)
  - [GitHub & Actions Practice](docs/guides/github-best-practices.md)
  - [Dynamic Workflows](docs/guides/dynamic-workflows.md)
  - [Session Roles](docs/guides/session-roles.md) — planner, coordinator and worker sessions
- **Reference:**
  - [LiteLLM contract snapshot](docs/litellm/README.md)
  - [Strata design system](docs/design-system/README.md)
  - [Future improvements](docs/future-improvements.md)
  - [EC2 proof of concept](poc/README.md)
  - [Build-run plans](docs/plans/README.md)
