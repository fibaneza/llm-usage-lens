# Running the collector locally against the sandbox account

Runs the collector's **real source adapters** (Cost Explorer, CloudWatch,
CloudTrail Lake, the inference-profile resolver) against one AWS account,
your own SSO profile, and writes the rollups to **DynamoDB Local**. Use it to
see real sandbox traffic on the dashboard before the AWS set-up and the
collector deploy, which stay last (Rule 30.5).

Spec: System Architecture — *Collector code layout* (the `scripts/run-sandbox.ts`
row and the 2026-12-14 agent decisions). This is a **user action**: it calls
AWS with your credentials. No Claude session runs it.

| Script | Sources | AWS calls | Writes |
|---|---|---|---|
| `run:local` | A small built-in data set | None | DynamoDB Local |
| `run:sandbox` (this guide) | The real adapters | Read-only, your `AWS_PROFILE` | DynamoDB Local only |
| `capture` ([collector-capture.md](collector-capture.md)) | Raw read calls | Read-only, your `--profile` | Files under `temp/` |

## How it works

```mermaid
flowchart LR
    U[You: aws sso login<br/>AWS_PROFILE=Sandbox-Admin] --> S[run-sandbox.ts]
    S -->|GetCallerIdentity| STS[(STS)]
    S -->|registry read| DDB[(DynamoDB Local :8000)]
    S -->|daily cost run only| CE[(Cost Explorer<br/>us-east-1)]
    S -->|ListMetrics / GetMetricData| CW[(CloudWatch<br/>ap-southeast-2)]
    S -->|only if EVENT_DATA_STORE_ID| CT[(CloudTrail Lake)]
    S -->|ListInferenceProfiles / tags| BR[(Bedrock)]
    S -->|rollups + sync status| DDB
    DDB --> D[Dashboard: pnpm dev]
```

Guards, checked before any AWS call:

- `AWS_PROFILE` must be set. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` or
  `AWS_SESSION_TOKEN` in the environment is refused: no static keys (Rule 50.1). Use an SSO profile; the script checks
  the environment, not what the profile resolves to.
- `DYNAMODB_ENDPOINT` must be local (`localhost`, `127.0.0.1`, `[::1]`,
  `dynamodb-local`); the default is `http://localhost:8000`. The script never
  writes to a real table.
- `AWS_REGION`, when set, must be `ap-southeast-2` (Rule 50.7).
- Only the **caller's own account** is collected, and it must be an active
  account in the local registry. Other registered accounts (seed data) are
  ignored, so they cost no Cost Explorer request or Lake scan.

## Prerequisites (once)

1. DynamoDB Local and the table:

   ```bash
   docker compose -f .devcontainer/docker-compose.yml up -d dynamodb-local
   pnpm db:create-table        # idempotent; also writes the registry marker
   ```

   For a clean dashboard with only sandbox data, use `pnpm db:seed:empty`
   instead (it resets the table).

2. Register the sandbox account in the local registry. Start the dashboard
   with the dev login (`AUTH_DEV_LOGIN=true`, [auth-setup.md](auth-setup.md) —
   *Dev-only local login*), sign in as an `internal-admin`, and add it in
   **Settings → AWS accounts → Add account** with its 12-digit id and region
   `ap-southeast-2`. The id stays in your local DynamoDB only; never commit
   it (Rule 50.9).

3. An SSO session:

   ```bash
   aws sso login --profile Sandbox-Admin
   aws sts get-caller-identity --profile Sandbox-Admin   # the account you registered
   ```

## Run

```bash
export AWS_PROFILE=Sandbox-Admin
pnpm --filter @llm-usage-lens/collector run:sandbox                 # daily cost run
pnpm --filter @llm-usage-lens/collector run:sandbox -- --costs skip # hourly run, no Cost Explorer
```

It ends with one line, for example
`run complete: status success, 3 rollups written, 0 priceMissing`, after one JSON
log line per warning. Then open the dashboard (`pnpm dev`): Overview and Cost by
department show the sandbox account's days.

### Options

| Setting | Values | Default | Effect |
|---|---|---|---|
| `--costs` | `profile`, `role`, `skip` | `role` if `COST_EXPLORER_ROLE_ARN` is set, else `profile` | `profile`: Cost Explorer with your profile's own credentials (a member account sees its own costs). `role`: assume `COST_EXPLORER_ROLE_ARN` first, as the Lambda does. `skip`: an hourly run, today only, no Cost Explorer |
| `COST_EXPLORER_ROLE_ARN` | An IAM role ARN | unset | The role `--costs role` assumes; your profile must be trusted by it |
| `EVENT_DATA_STORE_ID` | The bare event data store id | unset | Enables the CloudTrail Lake source (`byUser`, `byService`). Unset: skipped with a `cloudtrail-lake-skipped` warning and the per-user and per-service breakdowns stay empty |
| `DYNAMODB_ENDPOINT` | A local URL | `http://localhost:8000` | DynamoDB Local only |
| `DYNAMODB_TABLE_NAME` | A table name | `bedrock-usage` | The local table |

A cost run (`profile` or `role`) is pinned to 12:00 UTC today so the
collector's daily path runs (*Cost Explorer once a day*, CE1): it re-reads
the last three UTC days. Side effect: the local sync status shows 12:00 UTC
today as its last run, so the dashboard's next-sync countdown is off until
the next `skip` run. A `skip` run uses the real clock and reads today.

## Cost

Read-only calls, but not all free (Cost posture in `CLAUDE.md`):

| Call | Price (ap-southeast-2 / us-east-1, check the AWS pricing pages) | Per cost run |
|---|---|---|
| Cost Explorer `GetCostAndUsage`, `GetDimensionValues` | USD 0.01 per request | A few requests, about USD 0.05 |
| CloudWatch `GetMetricData` | Per 1,000 metrics requested | Cents |
| CloudTrail Lake query | Per GB scanned | Only with `EVENT_DATA_STORE_ID`; small for a sandbox |
| STS, Bedrock list calls, DynamoDB Local | Free | — |

Use `--costs skip` for repeated runs.

## The sandbox is not a monitoring account

The collector's CloudWatch adapter is written for the observability account,
the CloudWatch cross-account **monitoring account**: it takes the owning
account of each metric from `ListMetrics`' `OwningAccounts` and sets it as
each query's `AccountId`. A standalone or source account such as the sandbox
answers without `OwningAccounts` (seen in the CL4 capture), and the adapter
would drop every metric. The script therefore wraps the CloudWatch client:

- `ListMetrics` rows without `OwningAccounts` are attributed to the caller's account.
- The caller's own `AccountId` is dropped from `GetMetricData` queries (a
  non-monitoring account reads its own metrics without it).
- A monitoring account's answers pass through unchanged.

The deployed Lambda does not use this wrapper.

## Troubleshooting

| Message | Cause and fix |
|---|---|
| `Refusing: set AWS_PROFILE ...` | Export `AWS_PROFILE` after `aws sso login` |
| `Refusing: AWS_ACCESS_KEY_ID is set ...` | Unset the static keys; use the SSO profile |
| `Refusing to run against a non-local DYNAMODB_ENDPOINT ...` | Point at DynamoDB Local or unset the variable |
| `Refusing: the profile's account is not an active account ...` | Prerequisite 2; check `get-caller-identity` shows the account you added |
| `run:sandbox failed: AccountRegistryNotMigratedError` | Run `pnpm db:create-table` (or `pnpm db:backfill-account-registry` on an older table) |
| `run:sandbox failed: ExpiredTokenException` or `CredentialsProviderError` | `aws sso login --profile Sandbox-Admin` again |
| `status error`, then `account failed: cost source failed (AccessDeniedException)` | The profile cannot call Cost Explorer: use `--costs skip`, or `--costs role` with a role that trusts it |
| `0 rollups written` | No Bedrock traffic in the window: run the simulator (`bedrock-simulator-run.yml`), or the account id in Settings differs from the profile's |

Errors print the SDK error class only, never its message, because an AWS
error can echo an ARN or a token (Rule 50.6).
