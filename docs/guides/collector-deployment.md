# Deploying the collector to an AWS dev account

A step-by-step runbook for the first deploy of the Bedrock cost collector
(`apps/collector`) to a **dev** environment. Everything it uses is in this
repository: the CDK app in `infra/` and the one plain CloudFormation template
in `infra/management/`. No other repository is needed (Platform spec —
*IaC layout*, SC-D1).

Every step here is a **user action**: it changes AWS with your own SSO
credentials. No Claude session runs a deploy (Platform spec; CLAUDE.md).

Related documents:

| Document | Use it for |
|---|---|
| [aws-infrastructure.md](aws-infrastructure.md) | Reference: the collector's design, stacks, role permissions, undeploy, troubleshooting |
| [dashboard-deployment.md](dashboard-deployment.md) | The dashboard (DashboardServiceStack) and the CDK context you share with it |
| [collector-local-run.md](collector-local-run.md) | Running the real adapters on your laptop against DynamoDB Local, before any deploy |
| [operations.md](operations.md) | Alarms, redeploy, rotation after go-live |
| [github-deploy.md](github-deploy.md) | Steps 3 and 5 from GitHub Actions instead of your machine (`stacks = foundation`) |

## What gets deployed where

```mermaid
flowchart LR
    subgraph MGMT["Management account (payer), optional"]
        CER["CostExplorerReadRole<br/>infra/management/cost-explorer-read-role.yaml<br/>ce:GetCostAndUsage, ce:GetDimensionValues"]
    end
    subgraph OBS["Dev account (observability), ap-southeast-2"]
        F["LlmUsageLens-dev-Infra<br/>FoundationStack: bedrock-usage table, CMK,<br/>SSM parameters, registry marker (PB6)"]
        C["LlmUsageLens-dev-Collector<br/>CollectorStack: Lambda, role, log group,<br/>hourly rule, 2 alarms"]
        EDS[("CloudTrail Lake<br/>event data store, optional")]
        CW[("CloudWatch<br/>AWS/Bedrock metrics")]
        SNS[["Existing SNS<br/>alarm topic"]]
    end
    CE[("Cost Explorer API<br/>us-east-1")]
    C -->|"PutItem / Query"| F
    C -->|"StartQuery / GetQueryResults"| EDS
    C -->|"ListMetrics / GetMetricData"| CW
    C -->|"sts:AssumeRole, 12:00 UTC run only"| CER
    CER --> CE
    C -.->|alarms| SNS
```

## Choose a shape

The Cost Explorer role and the CloudTrail Lake store are **each optional**
(Platform spec — *Inputs*, SC-D6 to SC-D8):

| Shape | Context keys | You get | You give up |
|---|---|---|---|
| **Single dev account** (simplest) | `collectorEnabled=true` | Tokens and invocations from CloudWatch; Cost Explorer cost of the dev account, read with the collector's own role | Per-user and per-service breakdowns; other accounts' costs |
| **+ Lake** | `eventDataStoreId=<id>` | Adds per-user and per-service breakdowns | Lake ingestion and scan charges |
| **Organization** | `costExplorerRoleArn=<arn>` (+ `eventDataStoreId`) | Cost for every member account, through `CostExplorerReadRole` in the management account (step 1) | One stack in the management account |

Without the role, register **only the dev account** in step 4. Cost Explorer
then has no rows for any other registered account, and two UTC days later
such an account's day is written as an exact, finalized `$0` (Platform —
SC-D6). Use the organization shape for more than one account.
Without the role every run logs the warning `cost-explorer-own-account`;
without the store, `cloudtrail-lake-skipped`. Both are expected for that shape.
If the dev account is its own payer (not in an organization), its own role
already sees all its costs, so step 1 is not needed.

## Deploy order

```mermaid
flowchart TD
    P["0. Prerequisites"] --> Q{"Organization<br/>cost?"}
    Q -->|yes| CER["1. CostExplorerReadRole<br/>(management account)"]
    Q -->|no| SY
    CER --> SY["2. Synth with the collector inputs"]
    SY --> F["3. FoundationStack<br/>(writes the registry marker)"]
    F --> R["4. Register the account"]
    R --> C["5. CollectorStack"]
    C --> PR["6. IAM probe"]
    PR --> RUN["7. First run"]
    RUN --> V["8. Checks"]
```

The role can go first: its trust names the collector role by ARN
(`aws:PrincipalArn`), so it does not need the collector role to exist yet.

---

## 0. Prerequisites

**Gates in this repository** (implementation-phases — Phase 6 *Tasks*,
Deploy prerequisite). Both were met on 2026-12-14; `/phase-status` confirms:

- [x] CL4 (source adapters) is on `main`. Without it the function refuses to run.
- [x] PR1 (Sydney prices) is on `main`, so today's cost is priced before the
      12:00 UTC Cost Explorer run.

**Tools**, from the repository root:

```sh
corepack pnpm install
aws --version                                        # AWS CLI v2
pnpm --filter @llm-usage-lens/infra exec cdk --version
```

**Credentials.** SSO only, never static keys (Rule 50.1). One profile per
account; the names below are examples:

```sh
aws sso login --profile <dev-profile>          # the dev (observability) account
aws sso login --profile <management-profile>   # the management account
export AWS_PROFILE=<dev-profile>
aws sts get-caller-identity                    # check you are in the dev account
```

**AWS set-up in the dev account** (once):

- [ ] CDK bootstrap of `aws://<dev-account-id>/ap-southeast-2`, with a scoped
      `--cloudformation-execution-policies`, not `AdministratorAccess`
      ([dashboard-deployment.md](dashboard-deployment.md) §2).
- [ ] An **SNS topic** for alarms (its ARN is `alarmTopicArn`). If none exists:
      `aws sns create-topic --name llm-usage-lens-dev-alarms --region ap-southeast-2`,
      then subscribe your email to it.
- [ ] *Optional, for per-user and per-service data:* a **CloudTrail Lake event data store** in `ap-southeast-2` that receives
      Bedrock management events (its id is `eventDataStoreId`). In an
      organization it is the org store in the CloudTrail delegated
      administrator account; in a lone dev account an account-level store.
      Lake bills per GB ingested and scanned: small for a dev account, but
      not free (CLAUDE.md — *Cost posture*). The id is the last part of the
      store ARN (`.../eventdatastore/<id>`).
- [ ] Lambda concurrency quota above 10: the collector reserves 1, and Lambda
      keeps 10 unreserved. A new account's default of 10 needs a quota raise.
- [ ] For a multi-account org only: CloudWatch cross-account observability
      with this account as the monitoring account. A lone dev account reads its
      own metrics without it ([collector-local-run.md](collector-local-run.md) —
      *The sandbox is not a monitoring account*).

---

## 1. `CostExplorerReadRole` (management account; organization shape only)

Skip this step for a single dev account: leave `costExplorerRoleArn` unset and
the collector reads Cost Explorer with its own role.

The template is committed at
[`infra/management/cost-explorer-read-role.yaml`](../../infra/management/cost-explorer-read-role.yaml).
It creates one IAM role, `CostExplorerReadRole`, that:

- allows only `ce:GetCostAndUsage` and `ce:GetDimensionValues`, the two calls
  the collector makes (System Architecture — *Cost Explorer Role*);
- trusts only `arn:aws:iam::<ObservabilityAccountId>:role/llm-usage-lens-<AppEnv>-collector`.

It has no account id in it; you give the ids at deploy time (Rule 50.9). It is
plain CloudFormation, not CDK, so the management account needs no CDK
bootstrap (System Architecture — *Why plain CFN for CostExplorerReadRole*).

```sh
aws cloudformation deploy \
  --template-file infra/management/cost-explorer-read-role.yaml \
  --stack-name cost-explorer-read-role \
  --parameter-overrides ObservabilityAccountId=<dev-account-id> AppEnv=dev \
  --capabilities CAPABILITY_NAMED_IAM \
  --profile <management-profile> --region ap-southeast-2

aws cloudformation describe-stacks --stack-name cost-explorer-read-role \
  --query "Stacks[0].Outputs[?OutputKey=='RoleArn'].OutputValue" --output text \
  --profile <management-profile> --region ap-southeast-2
```

Keep the printed ARN: it is the `costExplorerRoleArn` input.

> **One environment per management account.** The role name is fixed, so the
> role trusts one collector at a time. Moving from `dev` to `prod` is a stack
> update with `AppEnv=prod`.

Optional check that the role grants what the collector needs:

```sh
aws iam simulate-principal-policy \
  --policy-source-arn <costExplorerRoleArn> \
  --action-names ce:GetCostAndUsage ce:GetDimensionValues \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text \
  --profile <management-profile>
# both "allowed"
```

---

## 2. Synth with the collector inputs

There is one CDK app for all three stacks, so synth needs the dashboard's
context too ([dashboard-deployment.md](dashboard-deployment.md) §3), even if
you deploy only the FoundationStack and the CollectorStack now. Keep the values
in an uncommitted file, for example `infra/cdk.context.local.json`, or pass
them with `-c`. Any collector key, or `collectorEnabled=true`, turns the
CollectorStack on (Platform spec — *Inputs*):

| Key | Value |
|---|---|
| `env` | `dev` |
| `account` | the dev account id |
| `alarmTopicArn` | the SNS topic of step 0 |
| `collectorEnabled` | `true` (needed only when neither key below is set) |
| `costExplorerRoleArn` | *optional:* the ARN printed in step 1 |
| `eventDataStoreId` | *optional:* the bare Lake store id |
| the other dashboard keys | as in the deployment guide |

```sh
cd infra
# Single dev account:
pnpm exec cdk synth --profile <dev-profile> \
  -c env=dev -c account=<dev-account-id> -c collectorEnabled=true \
  -c alarmTopicArn=<topic-arn> ...        # + the dashboard keys
# Organization: replace collectorEnabled with
#   -c costExplorerRoleArn=<costExplorerRoleArn> -c eventDataStoreId=<eds-id>
pnpm exec cdk ls ...                      # lists LlmUsageLens-dev-Infra, -App, -Collector
```

Synth bundles the Lambda with esbuild and makes no AWS change.

---

## 3. FoundationStack

```sh
pnpm exec cdk deploy LlmUsageLens-dev-Infra --profile <dev-profile> ...   # same -c keys
```

With a collector key or `collectorEnabled=true` set, this deploy also adds the collector role to the
table's resource policy and the CMK key policy. If the FoundationStack already
exists without them, redeploy it now; otherwise the first run fails with
`AccessDeniedException` from DynamoDB.

**No backfill step.** When the FoundationStack creates the table it also writes
the account-registry marker (`PK = SYSTEM`, `SK = MIGRATION#ACCOUNT_REGISTRY`;
unit PB6, Data Model — PB-D6). Without the marker every run stops before reading
any source.

---

## 4. Register the account

The collector reads only active accounts in the registry (unit CL6). Add the dev
account in the dashboard: **Settings → AWS accounts → Add account**, its
12-digit id and region `ap-southeast-2`. If the dashboard is not deployed yet,
deploy it first ([dashboard-deployment.md](dashboard-deployment.md) §6); the
collector runs without accounts but writes no rollup.

---

## 5. CollectorStack

```sh
pnpm exec cdk deploy LlmUsageLens-dev-Collector --exclusively \
  --profile <dev-profile> ...                                  # same -c keys
```

It creates the function `llm-usage-lens-dev-collector` (Node.js 26, arm64,
512 MB, 5 minutes, reserved concurrency 1), its role of the same name, the log
group `/llm-usage-lens/dev/collector`, the hourly rule (minute 0 of every UTC
hour) and four alarms (`CollectorErrorsAlarm`, `CollectorScheduleFailedAlarm`, `CollectorNoSuccessfulRunAlarm`, `CollectorCostRunFailedAlarm`)
to your topic.

---

## 6. IAM probe (CL6-D2)

The collector role trusts only `lambda.amazonaws.com`; do **not** widen its
trust to test it. Use the policy simulator:

```sh
ROLE=arn:aws:iam::<dev-account-id>:role/llm-usage-lens-dev-collector
IDX=arn:aws:dynamodb:ap-southeast-2:<dev-account-id>:table/bedrock-usage/index/GSI1
sim() { aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
  --query 'EvaluationResults[].EvalDecision' --output text "$@"; }

sim --action-names dynamodb:Query --resource-arns "$IDX" \
  --context-entries ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=ACCOUNTS,ContextKeyType=stringList
# a) allowed: the registry partition
sim --action-names dynamodb:Query --resource-arns "$IDX" \
  --context-entries ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=IDENTS,ContextKeyType=stringList
# b) implicitDeny: another partition
sim --action-names dynamodb:Query --resource-arns "$IDX"
# c) implicitDeny: no key
sim --action-names dynamodb:Scan --resource-arns "${IDX%/index/GSI1}"
# d) implicitDeny: no Scan
# e) with costExplorerRoleArn: allowed, the one cross-account hop
sim --action-names sts:AssumeRole --resource-arns <costExplorerRoleArn>
# e) without it: allowed, Cost Explorer with the collector's own role
sim --action-names ce:GetCostAndUsage ce:GetDimensionValues --resource-arns '*'
```

Any other answer: stop. The fix is a spec change, never a broader grant.

---

## 7. First run

Do not wait for the hour:

```sh
aws lambda invoke --function-name llm-usage-lens-dev-collector \
  --profile <dev-profile> --region ap-southeast-2 /tmp/out.json && cat /tmp/out.json
aws logs tail /llm-usage-lens/dev/collector --since 10m \
  --profile <dev-profile> --region ap-southeast-2
```

The run decides by the clock which kind it is (System Architecture — *Cost
Explorer once a day*, CE1):

| Invoked | Run | Cost Explorer |
|---|---|---|
| 12:00–12:59 UTC (23:00–23:59 AEDT, 22:00–22:59 AEST) | daily cost run, last three UTC days | through `CostExplorerReadRole`, or the collector's own role without it |
| any other hour | hourly run, today only | not called; today is priced from the price table |

So the first manual run usually does **not** call Cost Explorer.
The scheduled 12:00 UTC run does; check its log the next morning, or invoke by
hand in that hour.

---

## 8. Checks

- [ ] The log ends with `runComplete`; no `AccountRegistryNotMigratedError`,
      no `AccessDenied`.
- [ ] After the 12:00 UTC run: no `AccessDenied` on `sts:AssumeRole` or on
      `ce:*`. The warnings `cost-explorer-own-account` and
      `cloudtrail-lake-skipped` are expected when that key is unset.
- [ ] Dashboard **Settings → Sync and data** shows the new last run, in Sydney time.
- [ ] Overview shows today for the dev account. A model with no price shows
      "price missing", not `$0.00` (PM1).
- [ ] Both alarms are `OK`, and the next hourly run succeeds:
      `aws cloudwatch describe-alarms --alarm-name-prefix LlmUsageLens-dev-Collector --query 'MetricAlarms[].[AlarmName,StateValue]' --output text --profile <dev-profile> --region ap-southeast-2`.

**Cost of a dev deploy** (CLAUDE.md — *Cost posture*): Lambda and EventBridge
at 24 runs a day are within the free tier for most accounts; Cost Explorer is
about $0.01 per call, about $1.20 a month at one daily run; CloudTrail Lake
ingestion and scans, only with a store; the CMK ($1 a month, created by the FoundationStack);
CloudWatch Logs for 90 days.

---

## Rollback

```sh
pnpm exec cdk destroy LlmUsageLens-dev-Collector --exclusively --profile <dev-profile> ...
```

The table and its data stay (FoundationStack). To remove the collector's access
to the table, drop the collector keys and `collectorEnabled` and redeploy the FoundationStack. To
remove the Cost Explorer role:

```sh
aws cloudformation delete-stack --stack-name cost-explorer-read-role \
  --profile <management-profile> --region ap-southeast-2
```

(`.claude/settings.json` blocks `delete-*` for Claude sessions on purpose: this
is yours to run.) More symptoms and fixes:
[aws-infrastructure.md](aws-infrastructure.md) §8.
