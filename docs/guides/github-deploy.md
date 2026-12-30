# Deploying from GitHub Actions

How to deploy LLM Usage Lens (data stack, collector and dashboard) with the
**`llm-usage-lens: deploy`** workflow, without running `cdk deploy` on your own
machine. Source of truth: [Platform spec — *Deploy from GitHub*](../specs/2026-11-10-platform.md)
(GD-D1 to GD-D7).

Every step here is yours: creating the role and pressing **Run workflow**
change AWS. No Claude session deploys.

Related: [dashboard-deployment.md](dashboard-deployment.md) (inputs, secrets,
sign-in), [collector-deployment.md](collector-deployment.md) (collector shapes,
IAM probe, first-run checks), [operations.md](operations.md) (after go-live).

## How it fits together

```mermaid
flowchart LR
    subgraph GH["GitHub"]
        WF["llm-usage-lens: deploy<br/>(Run workflow, on main)"]
        ENV["Environment dev / prod<br/>variables"]
    end
    subgraph AWS["AWS account, ap-southeast-2"]
        OIDC["GitHub OIDC provider"]
        DR["llm-usage-lens-&lt;env&gt;-deployer<br/>(created once by a script)"]
        CDK["CDK bootstrap roles"]
        INFRA["LlmUsageLens-&lt;env&gt;-Infra"]
        COL["LlmUsageLens-&lt;env&gt;-Collector"]
        APP["LlmUsageLens-&lt;env&gt;-App"]
        ECR[("ECR repository")]
    end
    ENV --> WF
    WF -->|"OIDC token, no keys"| OIDC --> DR
    DR -->|"sts:AssumeRole"| CDK
    CDK --> INFRA & COL & APP
    DR -->|"docker push"| ECR
```

The workflow's `stacks` choice:

| `stacks` | Jobs | Use it for |
|---|---|---|
| `foundation` | Infra, then Collector (when a collector variable is set) | The first deploy, and any change to the table, key or collector |
| `dashboard` (default) | Build and push the image, then App | Every dashboard release |
| `all` | `foundation`, then `dashboard` | Later full redeploys. Not the first run: the secrets need the key the first `foundation` run creates |

## 1. One-time AWS setup (AWS CloudShell)

Open **CloudShell** in the target account, region **Asia Pacific (Sydney)
ap-southeast-2**. It already has the AWS CLI and your sign-in, so nothing is
installed on your laptop.

```sh
git clone https://github.com/<owner>/llm-usage-lens.git && cd llm-usage-lens
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

# a) CDK bootstrap, once per account and region. Prefer a scoped
#    execution policy over the AdministratorAccess default (Platform — IaC layout).
npx -y aws-cdk@2 bootstrap "aws://${ACCOUNT}/ap-southeast-2" \
  --cloudformation-execution-policies "arn:aws:iam::${ACCOUNT}:policy/<your-scoped-policy>"

# b) The deployer role GitHub assumes (also creates the GitHub OIDC provider if missing)
.github/scripts/aws/create-llm-usage-lens-deployer-role.sh dev
#    → prints the role ARN: keep it for DEPLOY_ROLE_ARN

# c) An SNS topic for alarms, if you have none
aws sns create-topic --name llm-usage-lens-dev-alarms --region ap-southeast-2
```

Also from [dashboard-deployment.md](dashboard-deployment.md) §2: the VPC with
private subnets, an ACM certificate for the hostname, and (create mode) the
company CIDRs, or (import mode) the shared ALB listener. For the collector:
the Lambda concurrency quota above 10 ([collector-deployment.md](collector-deployment.md) §0).

## 2. GitHub setup

1. **Settings → Environments**: create `dev` (and `prod` later). On both,
   limit deployment branches to `main` (the environment's own guard, which
   also covers the older in-stack CI role). On `prod`, also add **Required
   reviewers**.
2. **Settings → Secrets and variables → Actions → Variables** (on the
   environment, so `dev` and `prod` can differ). No secrets are needed.

| Variable | Required | Example |
|---|---|---|
| `DEPLOY_ROLE_ARN` | yes | the ARN printed in step 1b |
| `AWS_ACCOUNT_ID` | yes | `123456789012` |
| `VPC_ID`, `AVAILABILITY_ZONES`, `PRIVATE_SUBNET_IDS` | yes | `vpc-…`, `ap-southeast-2a,ap-southeast-2b`, `subnet-…,subnet-…` |
| `CERTIFICATE_ARN`, `DASHBOARD_HOSTNAME` | yes | ACM ARN, `llm-usage-lens.example.internal` |
| `ALARM_TOPIC_ARN` | yes | the topic of step 1c |
| `COMPANY_CIDRS` | create mode | `10.0.0.0/8` |
| `LISTENER_ARN`, `LISTENER_RULE_PRIORITY`, `ALB_SECURITY_GROUP_ID` | import mode | the shared ALB's |
| `MASTER_USERNAME` | before SSO | the break-glass user name |
| `ENTRA_CLIENT_ID`, `ENTRA_ISSUER` | with SSO | both or neither |
| `COLLECTOR_ENABLED` | for the collector | `true` |
| `COST_EXPLORER_ROLE_ARN`, `EVENT_DATA_STORE_ID`, `ROLLUP_RETENTION_DAYS` | optional | collector shapes ([collector-deployment.md](collector-deployment.md) *Choose a shape*) |
| `OPS_ROLE_ARN`, `DYNAMODB_VPC_ENDPOINT_ID` | optional (`OPS_ROLE_ARN` recommended in `prod`) | break-glass role, DynamoDB gateway endpoint |
| `LITELLM_ALLOWED_HOSTS`, `LITELLM_USER_SYNC_SCHEDULE`, `BASE_PATH` | optional | as in [dashboard-deployment.md](dashboard-deployment.md) §3 |
| `ECR_REPOSITORY_NAME` | optional | leave unset: the workflow reads it from SSM |

A required variable that is empty stops the run with
`missing required variable …` before anything is deployed.

## 3. First deploy, in order

1. **Actions → llm-usage-lens: deploy → Run workflow**, branch `main`,
   environment `dev`, stacks **`foundation`**. Creates the table, key,
   cluster, ECR repository, SSM parameters and the registry marker, then the
   collector.
2. **Secrets**, in CloudShell, with the new key (alias or ARN from the
   `LlmUsageLens-dev-Infra` stack's resources):
   ```sh
   aws ssm put-parameter --type SecureString --key-id <cmk-arn> \
     --name /llm-usage-lens/dev/app/auth-secret --value "$(openssl rand -base64 32)"
   # before SSO: the master user's Argon2id hash (auth-setup.md)
   aws ssm put-parameter --type SecureString --key-id <cmk-arn> \
     --name /llm-usage-lens/dev/auth/master-password-hash --value '<argon2id hash>'
   # with SSO: /llm-usage-lens/dev/app/entra-client-secret instead
   ```
3. **Run workflow** again with stacks **`dashboard`**: builds the image (tag =
   commit SHA), pushes it and deploys the service.
4. **DNS**: point `DASHBOARD_HOSTNAME` at the ALB (create mode: the ALB DNS
   name is in the App stack's resources).
5. **Sign in** and register the account: Settings → AWS accounts → Add
   account (collector-deployment.md §4). Then the IAM probe and first-run
   checks of collector-deployment.md §6 to §8, and the data-isolation check of
   dashboard-deployment.md §6 step 5.

After that, a dashboard release is one run with `dashboard`; a change to the
data stack or collector is a run with `foundation` (or `all`).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Could not assume role` / `Not authorized to perform sts:AssumeRoleWithWebIdentity` | The run is not on `main`, the environment name differs from the role's (`dev`/`prod`), or `DEPLOY_ROLE_ARN` points at another account |
| `SSM parameter … is not bootstrapped` / `cdk-hnb659fds-…-role` not found | Step 1a (CDK bootstrap) was not run in this account and region |
| `denied: … ecr:InitiateLayerUpload` | The ECR repository name does not start with `llmusagelens-<env>-infra-`; re-run the role script after checking the name in `/llm-usage-lens/<env>/infra/repository-name` |
| The App deploy fails on a missing parameter | Step 2 (secrets) was skipped |
| `dashboard` job skipped | The `foundation` job failed; fix it and re-run |

## Remove the role

```sh
.github/scripts/aws/create-llm-usage-lens-deployer-role.sh dev --delete
```

The GitHub OIDC provider is shared by the account and left in place.
