# PB-D6 (deployed-table backfill) and the first AWS deploy

Status: **decided 2026-12-09: option (C)** (user, on the decision card). Built as unit PB6.
Nothing here has touched AWS. Sources: Data Model — *Access Patterns*
(PERF-1b, PB-D1–PB-D6); System Architecture — *Collector code layout*
(CL6-D1–CL6-D5); Platform — *Data isolation*; runbooks
[aws-infrastructure.md](../guides/aws-infrastructure.md),
[dashboard-deployment.md](../guides/dashboard-deployment.md),
[operations.md](../guides/operations.md).

## 1. Why this is a hard deploy prerequisite now

Before CL6 the collector could fall back to a `Scan`. CL6 removed it: without
the marker item `PK = SYSTEM`, `SK = MIGRATION#ACCOUNT_REGISTRY` every run
throws `AccountRegistryNotMigratedError`, writes nothing and fires the error
alarm (CL6-D3, CL6-D4). So the marker must exist on the deployed table before
the collector's first run.

```mermaid
flowchart LR
    R[Collector run] --> M{Marker<br/>SYSTEM / MIGRATION#ACCOUNT_REGISTRY?}
    M -- no --> X[Stop: AccountRegistryNotMigratedError<br/>nothing written, alarm fires]
    M -- yes --> Q[Query GSI1 gsi1pk = ACCOUNTS] --> S[Sources -> rollups -> SyncStatus]
```

Two facts from the code shape the options:

1. **The table resource policy refuses every principal** except the dashboard
   task role, the collector role and `opsRoleArn` (break-glass)
   (`infra/lib/foundation-stack.ts`; Platform — *Data isolation*). A script run
   with an ordinary SSO admin session is **denied** by the table, whatever
   its IAM permissions.
2. **Neither app role may write `SYSTEM`.** The task role's write keys exclude
   it; the collector role only `GetItem`s it (CL6-D1). The marker needs a
   third writer.

And one fact about today: **no table is deployed yet.** The FoundationStack
creates `bedrock-usage` new, and every dashboard task that will ever run
against it runs PERF-1b code, so it never holds an account with the old keys.
The backfill's precondition ("every running task runs PERF-1b code") holds by
construction. On a new table the backfill has nothing to move: it only writes
the marker. That is exactly what `pnpm db:create-table` already does locally
(PB-D2: the marker is written only when the table was just created).

## 2. Options

| | (A) User-run script, `--allow-non-local` | (B) One-off migration Lambda | (C) Marker at table creation (recommended) | (D) Marker by hand, break-glass |
|---|---|---|---|---|
| What | `scripts/backfill-account-registry.ts` gains an explicit flag; run by the user | A Lambda with its own role, invoked once | FoundationStack writes the marker with a CDK custom resource, `attribute_not_exists` on create only | One `aws dynamodb put-item` |
| Runs as | `opsRoleArn` (the only human principal the table accepts) | A new role, added to the table policy and CMK grant | A singleton custom-resource role: `PutItem` on `SYSTEM` only, plus `kms:Encrypt`/`GenerateDataKey` | `opsRoleArn` |
| Handles a table with pre-PERF-1b accounts | Yes | Yes (needs `Scan` + `UpdateItem` on `ACCT#*`) | **No** (none exists; the stack creates the table new) | No |
| Rule exceptions | Dated exception to Rules 10.5 and 50.1, security review | None, but a new principal on the table | None | Break-glass record each time (operations — *Break-glass*) |
| Steps for the user | Sign in break-glass, run the script, review CloudTrail | Deploy, invoke, remove | **None**: part of the FoundationStack deploy | Sign in break-glass, one command, incident record |
| New code | Flag + endpoint guard + tests | Lambda + stack + tests | Custom resource + CDK test + spec line | Runbook text only |
| Repeatable for a new env (`dev`, `prod`) | Manual each time | Manual each time | Automatic | Manual each time |
| Main risk | Widens what repo scripts may do; break-glass for routine work | Most moving parts; a `Scan` principal on the table | A future non-empty table would need (A) anyway | Human error; break-glass misuse for routine work |

### Why (C)

- It is the PB-D2 rule applied to CDK: the stack that creates the table marks
  it migrated, as `createTable` does locally. Same reason, same behaviour.
- No human writes to the table, no break-glass session, no exception to Rules
  10.5 / 50.1, and no `Scan` anywhere in the deployed account.
- `dev` and `prod` come up identical with no extra step to forget.
- The custom resource's role is narrower than any app role: `PutItem` with
  `dynamodb:LeadingKeys` = `SYSTEM`, on this table only.

Guard (part of (C)): the custom resource runs only on `Create`, uses
`ConditionExpression: attribute_not_exists(PK)`, and never on `Update` or
`Delete`. Because the table is `RETAIN`, a stack re-created over a retained
table would import it; the data on it was written by PERF-1b code, so the
marker is still true. **If a pre-PERF-1b table is ever imported** (none
exists), (A) is the documented fallback and gets its own decision then.

### Cost of (C)

One small Lambda (the CDK `AwsCustomResource` provider) that runs once per
stack create: effectively zero (Lambda free tier), plus its log group.

## 3. What building (C) means (unit "PB6", after the decision)

1. Spec first: Data Model PB-D6 → decided (C), with the reason; Platform —
   *Data isolation* lists the custom-resource role as an allowed principal
   (`PutItem` on `SYSTEM` only); operations runbook *Account registry
   backfill* gets the deployed step.
2. `infra/lib/foundation-stack.ts`: `AwsCustomResource` `onCreate` →
   `DynamoDB.putItem` of the marker with the condition; its role added to the
   table policy's `ArnNotEquals` list and the CMK grant.
3. `infra/test/`: the synthesised stack has the custom resource, its policy is
   `PutItem` on the table with `LeadingKeys` = `SYSTEM` and nothing else, no
   `onUpdate` / `onDelete`, and the principal is in the table policy.
4. Gate: typecheck, lint, format, `vitest --project infra`, `cdk synth`.

## 4. First deploy: runbook checklist (all user actions)

Order matters: the collector role must be in the table policy before it runs,
the marker must exist before the first collector run, and the collector
deploy also waits for the Sydney prices (PR1) and CL4.

```mermaid
flowchart TD
    P[0. Prerequisites] --> F[1. FoundationStack<br/>table, CMK, marker - option C]
    F --> D[2. DashboardServiceStack<br/>deploy workflow]
    D --> V1[3. Dashboard smoke]
    V1 --> CE[4. CostExplorerReadRole<br/>management account]
    CE --> C[5. CollectorStack]
    C --> PR[6. IAM probe CL6-D2]
    PR --> I[7. First collector run]
    I --> V2[8. Verify in the dashboard]
    G{{Gates: CL4 done, PR1 prices, PB-D6 decided}} -.-> C
```

### 0. Prerequisites

- [ ] Gates met: CL4 merged, PR1 Sydney prices confirmed and merged, PB-D6
      decided and built.
- [ ] Everything in [dashboard-deployment.md](../guides/dashboard-deployment.md) §2
      (VPC, ACM cert, SNS topic, OIDC provider, scoped CDK bootstrap, GitHub
      environments, break-glass permission set, DynamoDB data events on the
      table).
- [ ] Collector inputs known: the `CostExplorerReadRole` ARN (step 4 creates
      it; the ARN is predictable) and, only if CloudTrail Lake is used, the
      event data store id (Q-56-3 said no Lake store).
- [ ] Org trail logs Bedrock **data** events for the member accounts (answer
      from CL4's G1).
- [ ] `aws sso login --profile <observability-profile>`.
- [ ] `pnpm --filter @llm-usage-lens/infra synth` with the real context is
      clean (no warnings about missing collector inputs).

### 1. FoundationStack

- [ ] `pnpm exec cdk deploy LlmUsageLens-<env>-Infra` with the dashboard and
      collector context keys ([aws-infrastructure.md](../guides/aws-infrastructure.md) §5b).
- [ ] With (C): confirm the marker exists, read-only, as break-glass or from
      the dashboard's first account list (step 3). Expected item:
      `PK = SYSTEM`, `SK = MIGRATION#ACCOUNT_REGISTRY`.

### 2-3. Dashboard

- [ ] Run `llm-usage-lens-deploy.yml` for `<env>` (dashboard-deployment §6).
- [ ] Sign in, open Settings → AWS accounts, add the sandbox account. It
      shows in the list (the list is the GSI1 `Query` once the marker exists).

### 4. CostExplorerReadRole (management account)

- [ ] Deploy the committed template `infra/management/cost-explorer-read-role.yaml`
      with `ObservabilityAccountId=<observability-account-id> AppEnv=<env>`
      ([collector-deployment.md](../guides/collector-deployment.md) step 1;
      amended 2026-12-14, unit SC1: previously a hand-saved snippet with a
      `CollectorRoleName` parameter).

### 5. CollectorStack

- [ ] `pnpm exec cdk deploy LlmUsageLens-<env>-Collector --exclusively`.
- [ ] The schedule is on, reserved concurrency is 1 (CL5).

### 6. IAM probe (CL6-D2)

The collector role trusts only `lambda.amazonaws.com`, so the probe uses the
IAM policy simulator (identity policy) and the first real run (positive path).
Do **not** widen the role's trust to call as it.

```bash
ROLE=arn:aws:iam::<observability-account-id>:role/llm-usage-lens-<env>-collector
IDX=arn:aws:dynamodb:ap-southeast-2:<observability-account-id>:table/bedrock-usage/index/GSI1

# a) Must be "allowed": the registry partition
aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
  --action-names dynamodb:Query --resource-arns "$IDX" \
  --context-entries ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=ACCOUNTS,ContextKeyType=stringList \
  --query 'EvaluationResults[].EvalDecision'

# b) Must be "implicitDeny": another GSI1 partition
aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
  --action-names dynamodb:Query --resource-arns "$IDX" \
  --context-entries ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=IDENTS,ContextKeyType=stringList \
  --query 'EvaluationResults[].EvalDecision'

# c) Must be "implicitDeny": no key at all (the Null condition)
aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
  --action-names dynamodb:Query --resource-arns "$IDX" \
  --query 'EvaluationResults[].EvalDecision'

# d) Must be "implicitDeny": no Scan anywhere
aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
  --action-names dynamodb:Scan \
  --resource-arns "${IDX%/index/GSI1}" \
  --query 'EvaluationResults[].EvalDecision'
```

- [ ] a) allowed, b) c) d) implicitDeny. Any other answer: stop, do not
      broaden the grant; the fix is a spec change (CL6-D2).
- [ ] Step 7's real run is the live positive check: if DynamoDB evaluates
      `LeadingKeys` on the GSI differently from the simulator, the run fails
      with `AccessDenied` before any source call and writes nothing.

### 7. First collector run

```bash
aws lambda invoke --function-name llm-usage-lens-<env>-collector \
  --profile <observability-profile> --region ap-southeast-2 /tmp/out.json
aws logs tail /llm-usage-lens/<env>/collector --since 10m \
  --profile <observability-profile> --region ap-southeast-2
```

- [ ] Logs end with `runComplete`; no `AccountRegistryNotMigratedError`, no
      `AccessDenied`.

### 8. Verify

- [ ] Settings → Sync shows the new `lastRunAt` (Sydney time).
- [ ] Overview shows yesterday and today for the sandbox account; models with
      no price show "price missing" (PM1), not `$0.00`.
- [ ] Error alarm is `OK`; the next hourly run also succeeds.
- [ ] Rollback if needed: `cdk destroy LlmUsageLens-<env>-Collector
      --exclusively` (the table and its data stay; [aws-infrastructure.md](../guides/aws-infrastructure.md) §6).

## 5. Decision asked of the user

PB-D6: **(C) marker at table creation** (recommended), (A) user-run script as
break-glass, (B) migration Lambda, or (D) marker by hand. After the decision
the spec records it (Rule 00.3) and unit PB6 builds it test-first.
