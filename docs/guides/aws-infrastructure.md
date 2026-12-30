# AWS Infrastructure Guide — Bedrock Cost Collector

Operational runbook for the AWS side of the project: how the collector pipeline
is designed, how it works at runtime, and the CLI commands to deploy and
undeploy it.

> Design source of truth: [docs/specs/2026-05-15-system-architecture.md](../specs/2026-05-15-system-architecture.md). This
> guide is the *operational* companion — it does not redefine architecture
> decisions, it explains how to run them.

---

## 1. What runs in AWS

Only the **collector** runs in AWS. The Next.js dashboard is hosted separately
(see [docs/guides/dashboard-deployment.md](dashboard-deployment.md)). The collector is a serverless pipeline that
gathers Bedrock cost and usage data hourly and writes aggregated rollups to
DynamoDB.

### Account layout

| Account | Role |
|---------|------|
| **Management** | Owns AWS Organizations, the org CloudTrail, and Cost Explorer. Hosts the `CostExplorerReadRole`. |
| **Observability** | Runs the collector Lambda, DynamoDB, EventBridge. The CloudWatch monitoring account and CloudTrail Lake delegated administrator. |
| **Member accounts** | One per team. Linked as CloudWatch observability source accounts; Bedrock activity captured by the org CloudTrail. No custom roles deployed here. |

### Data sources

| Source | Provides | Exactness |
|--------|----------|-----------|
| **Cost Explorer** (management acct, via assumed role) | Per-account, per-model cost | Exact (yesterday); lagging 8–24h (today) |
| **CloudWatch** (cross-account observability) | Per-model tokens, invocations, latency | Exact — authoritative for rollup totals |
| **CloudTrail Lake** (observability acct) | Per-user and per-service attribution | Exact counts; cost is a proportional estimate |

---

## 2. How it works

An EventBridge cron rule fires the Lambda **every hour**. Each run:

1. Reads the account registry from DynamoDB (`AccountMeta` items with `active: true`).
2. On the daily run only (the run starting in the 12:00 UTC hour; amended
   2026-12-14, unit CE1), assumes `CostExplorerReadRole` in the management
   account and queries Cost Explorer for the three-day window. Other runs skip
   Cost Explorer.
3. Queries CloudTrail Lake for per-user / per-service attribution.
4. Queries CloudWatch for per-model token and invocation totals.
5. Normalizes raw Bedrock model IDs to canonical keys, merges the three sources
   per account per day (see the spec's *Three-source merge rules*).
6. Writes/overwrites `DailyRollup` items via `BatchWriteItem` (25/batch).
7. Updates the `SyncStatus` item (`lastRunAt`, `nextScheduledAt`, status, counts).

**Refresh window (amended 2026-12-13, unit CL4: three UTC days; amended
2026-12-14, unit CE1: the daily run only):** the daily run (12:00 UTC hour)
rewrites the day before yesterday, yesterday and today. A day two UTC days old
is finalized (`costFinalized: true`); yesterday is finalized only when Cost
Explorer has a row for every model with tokens; today is estimated. When Cost Explorer returns
no rows for today, cost falls back to a token-based estimate from the shared
static price table. The other hourly runs read only today, call no Cost Explorer
and price today from the static table (`costFinalized: false`).

**Price table upkeep (unit PR1).** The entries live in
`packages/shared/src/prices/bedrock-ap-southeast-2.ts` and are append-only.
To add or refresh them: read `region_index.json` of `AmazonBedrockFoundationModels`
(`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/region_index.json`),
download the `currentVersionUrl` of `ap-southeast-2` with `curl -o <file>`, and run
`pnpm prices:generate <file> [--out <path>] [--source <url>]` (no network call; missing
rates go to stderr). Nova models are in the `AmazonBedrock` offer, not
`AmazonBedrockFoundationModels`: download that offer's `ap-southeast-2` file and add
`--offer amazon` (PR1b-D2). Confirm each number against the pricing page, then append the
entries; never edit an existing one.

**Lambda config:** Node.js 26.x on arm64 (was 24.x until 2026-12-30), 5-minute timeout, 512 MB, reserved
concurrency 1 (two hourly runs never overlap), no automatic retry of a failed
run (the next hourly run re-collects today, and the next daily cost run at 12:00 UTC the last three UTC days; amended 2026-12-14, CE1).

---

## 3. Infrastructure as Code

Two stacks, both deployed through the CloudFormation control plane
(unit CL5, 2026-12-09; previously a SAM template):

| Stack | Tool | Account | Contents |
|-------|------|---------|----------|
| `LlmUsageLens-<env>-Collector` | AWS CDK (`infra/lib/collector-stack.ts`) | Observability (the dashboard's account, Q-56-1) | Lambda `llm-usage-lens-<env>-collector`, its role `llm-usage-lens-<env>-collector`, the log group `/llm-usage-lens/<env>/collector` (CMK, 90 days), the hourly EventBridge rule, two alarms to the existing SNS topic |
| `cost-explorer-read-role` | Plain CloudFormation (`infra/management/cost-explorer-read-role.yaml`, §5a) | Management | `CostExplorerReadRole` (trusts the collector role) |

The **`bedrock-usage` table is not in the collector stack.** It belongs to the
CDK FoundationStack ([Platform spec](../specs/2026-11-10-platform.md) —
*Created resources*), with its resource policy and CMK. The collector reads the
table name and ARN and the CMK ARN from the FoundationStack's SSM parameters
(`/llm-usage-lens/<env>/infra/*`), never from CloudFormation exports. Undeploying
the collector never touches the table.

The CollectorStack exists in the CDK app when either collector key is set or
`collectorEnabled=true`; each key is optional on its own (Platform spec —
*Inputs*, SC-D6 to SC-D8; unit SC1, 2026-12-14, previously a required pair):

| Context key | Example | Notes | Unset |
|---|---|---|---|
| `costExplorerRoleArn` | `arn:aws:iam::000000000000:role/CostExplorerReadRole` | The role of §5a, in the management account: the organization option | Cost Explorer with the collector's own role (`ce:GetCostAndUsage`, `ce:GetDimensionValues`); costs of that account only; every run logs `cost-explorer-own-account` |
| `eventDataStoreId` | the CloudTrail Lake event data store id | Letters, digits, `-`, `_` only (it enters the Lake query text) | No Lake query; per-user and per-service breakdowns stay empty; every run logs `cloudtrail-lake-skipped` |
| `collectorEnabled` | `true` | Builds the collector with neither key | `false` with a key fails synth |

With a CollectorStack, the FoundationStack also lets the collector role past the table
resource policy and grants it key use on the CMK, so the FoundationStack is
redeployed first.

**Bundling.** `cdk synth` bundles `apps/collector/src/lambda.ts` with esbuild
(the repo-root `esbuild` devDependency): `@llm-usage-lens/shared` and the AWS SDK
are inlined, because a `workspace:*` package cannot be resolved at runtime.
`infra/test/collector-bundle.test.ts` (T-CL30) checks this.

**What the role may do** (System Architecture — *IAM Architecture*; asserted by
`infra/test/collector-stack.test.ts`, T-CL28): CloudWatch `GetMetricData` and
`ListMetrics`; CloudTrail Lake `StartQuery` and `GetQueryResults` on the one
event data store (only with `eventDataStoreId`); Bedrock `GetInferenceProfile`, `ListTagsForResource` and
`GetProvisionedModelThroughput` on Sydney profile and provisioned-model ARNs, and `ListInferenceProfiles` on `*` (it has no resource-level permission);
`sts:AssumeRole` on `CostExplorerReadRole` only (with `costExplorerRoleArn`;
without it, `ce:GetCostAndUsage` and `ce:GetDimensionValues` instead); DynamoDB `PutItem` and
`BatchWriteItem` on `ACCT#*` and `SYSTEM`, `GetItem` and `Query` on `ACCT#*`,
`Query` on `index/GSI1` for the `ACCOUNTS` partition only (the account
registry, unit CL6), `GetItem` on `SYSTEM` (the PERF-1b migration marker) and
no `Scan`; `kms:Decrypt` and
`kms:GenerateDataKey` on the CMK; writes to its own log group.

---

## 4. Prerequisites

> **Deploy gates.** The first deploy waited for unit CL4 (the source
> adapters; without them the function refuses to run), unit PR1 (the Sydney
> prices) and the account-registry marker on the deployed table; all three are
> met: CL4 and PR1 are built, and the FoundationStack writes the marker itself
> when it creates the table (unit PB6, Data Model — PB-D6), so there is no
> backfill step. Without the marker every collector run stops before reading
> any source and leaves `SyncStatus` as it was (System Architecture, CL6-D3)
> (implementation-phases — Phase 6 *Tasks*, Deploy prerequisite). *(amended
> 2026-12-14, unit SC1; previously "Not deployable yet".)*
>
> **First dev deploy check (CL6-D2).** With the collector role, a `Query` on
> `index/GSI1` for `gsi1pk = ACCOUNTS` must succeed and one for
> `gsi1pk = IDENTS` must return `AccessDenied`. If either fails, stop and
> change the spec; never broaden the grant.

Install and authenticate before any deploy:

```sh
# AWS CLI + SSO login (use a profile, never static keys; Rule 50.1)
aws --version
aws sso login --profile <observability-profile>

# CDK CLI comes from the infra workspace
pnpm --filter @llm-usage-lens/infra exec cdk --version
```

One-time AWS setup (done once per organization — implementation-phases,
Phase 6 *One-Time AWS Setup*):

- CloudWatch cross-account observability enabled org-wide, with the
  observability account as the monitoring account.
- Organization CloudTrail configured; the observability account is the
  CloudTrail delegated administrator, with an org event data store.
- The account has room for a reserved concurrency of 1: Lambda keeps at least
  10 unreserved, so an account whose concurrency quota is still the new-account
  default of 10 must ask for a higher quota first.
- The existing alarm SNS topic (the dashboard's `alarmTopicArn`) allows
  `cloudwatch.amazonaws.com` to publish (the default for a topic CloudWatch
  alarms already use).

---

## 5. Deploy (user action)

Runs never deploy (Platform spec). Order: FoundationStack → CollectorStack →
`CostExplorerReadRole` (any order works for the role: its trust matches the
collector role by ARN). For a first dev deploy, follow
[collector-deployment.md](collector-deployment.md) step by step.

### 5a. `CostExplorerReadRole` (management account, one-time)

The template is committed:
[`infra/management/cost-explorer-read-role.yaml`](../../infra/management/cost-explorer-read-role.yaml)
(unit SC1, 2026-12-14; Platform spec — *IaC layout*, SC-D1). It holds no
account id: the observability account id and the environment are parameters
(Rule 50.9). It allows `ce:GetCostAndUsage` and `ce:GetDimensionValues`, and
its trust names the observability account root narrowed by `aws:PrincipalArn`
to `llm-usage-lens-<AppEnv>-collector`, so the role can be created before or
after the collector role exists. `infra/test/cost-explorer-read-role.test.ts`
asserts all of this.

```sh
aws cloudformation deploy \
  --template-file infra/management/cost-explorer-read-role.yaml \
  --stack-name cost-explorer-read-role \
  --parameter-overrides ObservabilityAccountId=<observability-account-id> AppEnv=<env> \
  --capabilities CAPABILITY_NAMED_IAM \
  --profile <management-profile> \
  --region ap-southeast-2
```

The stack output `RoleArn` is the `costExplorerRoleArn` context value. The
step-by-step dev runbook is [collector-deployment.md](collector-deployment.md).

### 5b. FoundationStack, then the CollectorStack (observability account)

The CDK context is the dashboard's (see
[dashboard-deployment.md](dashboard-deployment.md)) plus the collector keys, each
optional, or `collectorEnabled=true` (§3); the organization shape:

```sh
cd infra
pnpm exec cdk synth --profile <observability-profile> \
  -c costExplorerRoleArn=<role-arn> -c eventDataStoreId=<eds-id> # + the dashboard keys

pnpm exec cdk deploy LlmUsageLens-<env>-Infra --profile <observability-profile> ...
pnpm exec cdk deploy LlmUsageLens-<env>-Collector --exclusively \
  --profile <observability-profile> ...
```

### Verify

```sh
# Trigger a run now instead of waiting for the hour
aws lambda invoke --function-name llm-usage-lens-<env>-collector \
  --profile <observability-profile> --region ap-southeast-2 /tmp/out.json && cat /tmp/out.json

# Tail the logs (one JSON line per event; runComplete ends a run)
aws logs tail /llm-usage-lens/<env>/collector --follow \
  --profile <observability-profile> --region ap-southeast-2
```

A healthy run writes `DailyRollup` items and updates `SyncStatus`; the dashboard's
Settings → Sync shows the new `lastRunAt`.

---

## 6. Undeploy (user action)

Deleting the CollectorStack removes the function, its role, the schedule and the
alarms. The log group is deleted with it. The table and its data stay: they
belong to the FoundationStack.

```sh
cd infra
pnpm exec cdk destroy LlmUsageLens-<env>-Collector --exclusively \
  --profile <observability-profile>
```

Then remove the two collector context keys and redeploy the FoundationStack, so
the table resource policy and key policy stop naming the collector role.
`CostExplorerReadRole` is removed from the management account only when
decommissioning entirely (delete the `cost-explorer-read-role` stack from the
console or the CLI). Org-level setup (observability links, org CloudTrail) is
shared and stays.

---

## 7. CI/CD

Built 2026-12-30 (unit GD1): the deploy workflow's `foundation` job deploys
the FoundationStack and the CollectorStack, through the out-of-band
`llm-usage-lens-<env>-deployer` role (Platform — GD-D4). Running it is the
user's action; runbook [github-deploy.md](github-deploy.md).

---

## 8. Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| `cdk synth` fails with `esbuild` not found | Dependencies not installed: run `pnpm install` at the repo root |
| The function logs "source adapters are not built yet" | Unit CL4 has not landed; the stack must not be deployed before it |
| The function fails at start with `Invalid collector environment: AWS_REGION` | The stack was deployed outside `ap-southeast-2` (Rule 50.7) |
| `AccessDenied` assuming `CostExplorerReadRole` | The role's trust does not name `llm-usage-lens-<env>-collector` (the stack of §5a was deployed with another `AppEnv`), or that stack is not deployed |
| Warning `cost-explorer-own-account` in every run | Expected without `costExplorerRoleArn`: only the collector account's costs. Deploy §5a and set the key for the organization |
| Warning `cloudtrail-lake-skipped` in every run | Expected without `eventDataStoreId`: no per-user or per-service breakdown |
| `AccessDeniedException` on `ce:GetDimensionValues` | The role predates unit SC1 (it allowed only `GetCostAndUsage`): update the stack from the committed template |
| `AccessDeniedException` from DynamoDB | The FoundationStack was not redeployed with the collector keys or `collectorEnabled=true`, so the table resource policy does not list the collector role |
| Deploy fails setting reserved concurrency | The account's unreserved concurrency would fall below 10; raise the Lambda concurrency quota |
| `SyncStatus` never updates | The run fails before step 7 — check the log group and the `CollectorErrorsAlarm` |
| Today's cost is 0 | Expected if Cost Explorer has no rows yet; the token-based fallback fills it when the price table has entries (unit PR1) |

---

## Related docs

- [docs/guides/dashboard-deployment.md](dashboard-deployment.md) — hosting the Next.js dashboard
- [docs/guides/auth-setup.md](auth-setup.md) — Auth.js + Microsoft Entra ID and AWS credentials
- [docs/specs/2026-05-15-system-architecture.md](../specs/2026-05-15-system-architecture.md) — full architecture design
- [docs/specs/2026-05-15-implementation-phases.md](../specs/2026-05-15-implementation-phases.md) — Phase 6 build plan
