# Dashboard Deployment Guide - ECS Fargate (CDK)

Operational runbook for building and deploying the Next.js dashboard
(`apps/dashboard`) on **AWS ECS Fargate**, defined in CDK under `infra/`.
This replaces the Netlify runbook (retired 2026-11-10, Phase 4R.P).

> Source of truth: the [Platform spec](../specs/2026-11-10-platform.md).
> **To deploy from GitHub Actions instead of your machine**, follow
> [github-deploy.md](github-deploy.md) (Platform — GD-D1 to GD-D7); this guide
> stays the reference for the inputs, secrets and sign-in.
> Day-two procedures (alarms, rotation, undeploy) are in
> [operations.md](operations.md). **Deploying is always a user action**;
> agents run `cdk synth` only and never call AWS.

## 1. Hosting model

- Image built from `apps/dashboard/Dockerfile` (Next.js `output: "standalone"`,
  Node 24, non-root, port 3000), stored in the FoundationStack's ECR repository.
- Two stacks per environment (`dev` or `prod`), region `ap-southeast-2`
  (`COLLECTOR_REGION`, Rule 50.7):
  - `LlmUsageLens-<env>-Infra`: DynamoDB table, KMS CMK, ECS cluster, ECR
    repository, SSM parameters `/llm-usage-lens/<env>/infra/*`. Termination
    protection on; the table and CMK are `RETAIN`.
  - `LlmUsageLens-<env>-App`: task definition, Fargate service, log groups,
    alarms, roles, target group and listener rule, the CI deploy role.
- Stacks share values through SSM parameters, never CloudFormation exports.
- Credentials: the task role through the default chain; no static AWS keys
  (Rule 50.1). `DYNAMODB_ENDPOINT` is never set in the task.

## 2. Prerequisites (user actions)

- Existing VPC with private subnets and Transit Gateway routing (Entra ID
  sign-in egress); an ACM certificate; an SNS alarm topic.
- Either an existing ALB HTTPS listener (import mode) or a list of company
  CIDRs (create mode builds one internal ALB).
- The account's GitHub OIDC provider
  (`token.actions.githubusercontent.com`); create it once if absent.
- AWS SSO session: `aws sso login` with `AWS_PROFILE` set (Rule 50.1).
- CDK bootstrap for the account/region, run with a scoped
  `--cloudformation-execution-policies` (a customer-managed policy limited to
  what the stacks create), **not** `AdministratorAccess`. The CI deploy role
  assumes the bootstrap deploy role, so an over-broad execution policy
  widens what CI can do; leaving the default is a recorded residual risk.
- GitHub environments `dev` and `prod` (Settings, Environments). The CI role
  trust is scoped to `repo:<owner/repo>:environment:<env>`, so the deploy
  job only works from an environment of that name. Add protection rules
  (required reviewers) on `prod`.
- **Break-glass permission set (`prod`, recommended)** — Platform spec,
  *Data isolation*. In IAM Identity Center create a dedicated permission set
  (for example `LlmUsageLensBreakGlass`) with read and write on the
  `bedrock-usage` table and `kms:Decrypt` on the project CMK only; assign it
  to one or two named people, with MFA. Note its role ARN in the account (IAM
  roles, `AWSReservedSSO_LlmUsageLensBreakGlass_<suffix>`, under the path
  `/aws-reserved/sso.amazonaws.com/...`) for `opsRoleArn`. Re-provisioning
  the permission set changes the suffix: update `opsRoleArn` and redeploy
  the FoundationStack.
- **CloudTrail data events on the table** — on the account trail, an
  advanced event selector for DynamoDB data events on the table ARN, so
  break-glass reads and writes can be reviewed (small per-event cost).

## Configuration file

The image carries `apps/dashboard/config/config.yaml` (owned by `root:root`,
mode `0444`, so the runtime `app` user cannot change it), which the server loads once at start
([System Architecture — *Configuration file*](../specs/2026-05-15-system-architecture.md)).
It holds non-secret organisation settings only; secrets stay in SSM and the
task environment. Changing it means a rebuild and redeploy
([operations runbook — *Change the configuration file*](operations.md#change-the-configuration-file)).
No CDK input is needed: the task definition does not set `APP_CONFIG_FILE`.

**Image smoke check (after a deploy).** In the first trace after the task
starts, the `config.loaded` span's `config.file_set_key_paths` attribute
lists the keys the file sets (names only, never values). An empty list means
the shipped file sets nothing; a task that fails to start with a
configuration error names the key path in its log. Before a deploy, check
the image locally: `docker run --rm --entrypoint sh <image> -c 'id -u; stat -c "%U:%G %a" config config/config.yaml; node -v'`
prints `1001`, `root:root 555` for `config`, `root:root 444` for the file,
and `v24.22.3` — the directory must be traversable and the file read-only
(SEC1, 2026-11-18).

## 3. Inputs (CDK context)

Pass with `-c key=value`; lists are comma-separated. Never commit real values
(Rule 50.9); examples use placeholders.

| Key | Mode | Example |
|---|---|---|
| `env` | both | `dev` or `prod` |
| `account` | both | `123456789012` |
| `vpcId` | both | `vpc-00000000000000000` |
| `availabilityZones` | both | `ap-southeast-2a,ap-southeast-2b` |
| `privateSubnetIds` | both | `subnet-00000000000000001,subnet-00000000000000002` |
| `certificateArn` | both | ACM certificate ARN |
| `dashboardHostname` | both | `llm-usage-lens.example.internal` |
| `alarmTopicArn` | both | existing SNS topic ARN. With `litellmUserSyncSchedule`, add this statement to the topic policy (CDK cannot edit an imported topic): Allow, Principal `{"Service": "events.amazonaws.com"}`, Action `sns:Publish`, Resource the topic ARN, Condition `ArnEquals` `aws:SourceArn` = the `UserSyncFailedRuleArn` stack output. If the topic is KMS-encrypted, also allow `events.amazonaws.com` `kms:GenerateDataKey*` and `kms:Decrypt` on the key |
| `entraClientId` | both | Entra application (client) ID (non-secret); the workflow reads `vars.ENTRA_CLIENT_ID` |
| `entraIssuer` | both | `https://login.microsoftonline.com/<tenant>/v2.0`; the workflow reads `vars.ENTRA_ISSUER` |
| `githubRepository` | both | `owner/repo` |
| `imageTag` | both | image tag, default `latest` |
| `masterUsername` | both | optional break-glass master user name; its hash is a hand-managed SSM SecureString (the TOTP secret parameter is no longer read since 2026-11-27, Access Control D38, and no longer wired since 2026-12-01; delete it by hand after the next deploy, see section 5) under `/llm-usage-lens/<env>/auth/` |
| `opsRoleArn` | both | `prod`: the break-glass permission set's role ARN (section 2; recommended — synth warns when unset); `dev`: unset or your usual admin role |
| `dynamodbVpcEndpointId` | both | optional existing DynamoDB gateway endpoint, e.g. `vpce-00000000000000000` |
| `litellmAllowedHosts` | both | optional LiteLLM hostname (with `:port` if not 443); becomes the non-secret `LITELLM_ALLOWED_HOSTS` container environment variable |
| `litellmUserSyncSchedule` | both | optional (unit SYNC2); the recommended expression is `cron(0 18 * * ? *)`, 18:00 UTC (04:00 AEST and 05:00 AEDT in Sydney). Absent or `off`: no schedule, role, rule or alarm is created; there is no default. Deploying is the user's action |
| `listenerArn`, `listenerRulePriority`, `albSecurityGroupId` | import | listener ARN, unique priority agreed with the ALB owner, the ALB's security group |
| `companyCidrs` | create | `10.0.0.0/8` (never `0.0.0.0/0`) |

Import mode is selected when `listenerArn` is present.

## 4. Secrets

Create these SSM SecureStrings yourself; CDK never creates or reads them:

```sh
aws ssm put-parameter --type SecureString --key-id <cmk-alias-or-arn> \
  --name /llm-usage-lens/<env>/app/auth-secret --value "$(openssl rand -base64 32)"
aws ssm put-parameter --type SecureString --key-id <cmk-alias-or-arn> \
  --name /llm-usage-lens/<env>/app/entra-client-secret --value '<Entra client secret>'
```

The task definition injects them as `AUTH_SECRET` and
`AUTH_MICROSOFT_ENTRA_ID_SECRET`. Non-secret Entra values and
`NEXT_PUBLIC_APP_URL` (`https://<dashboardHostname>`) are plain environment.
`AUTH_DEV_LOGIN` must stay unset in the task. Register
`https://<dashboardHostname>/api/auth/callback/microsoft-entra-id` as a redirect URI in the Entra
app registration.

## 5. Synth (safe, no AWS calls)

```sh
pnpm --filter @llm-usage-lens/infra synth -c env=dev -c account=123456789012 \
  -c vpcId=vpc-00000000000000000 ...   # all inputs from section 3
```

## 6. Deploy (user action)

Order: FoundationStack, then DashboardServiceStack.

1. `cdk deploy LlmUsageLens-<env>-Infra` (once; from `infra/`, with the
   inputs). Note the table, key, cluster and repository outputs in SSM.
2. Create the two secrets (section 4).
3. Build and push the image, then deploy the DashboardServiceStack. Locally:
   `docker build -f apps/dashboard/Dockerfile -t <repo-uri>:<tag> .`, `docker push`, then
   `cdk deploy LlmUsageLens-<env>-App --exclusively -c imageTag=<tag> ...`. Or
   run every step of this section from GitHub with the
   `llm-usage-lens-deploy.yml` workflow ([github-deploy.md](github-deploy.md)).
4. Create the internal DNS record: `<dashboardHostname>` to the ALB
   (CNAME or alias). In create mode the ALB DNS name is a stack output; in
   import mode it is the shared ALB's.
5. Verify the data isolation (Platform spec — *Data isolation*), in `dev`
   first: a `GetItem` on the table with an account admin role that is **not**
   `opsRoleArn` must return `AccessDeniedException`, and the dashboard must
   still sign in and load. Only then deploy the FoundationStack to `prod`.

Writes are accepted only when the browser's `Origin` host equals the `Host`
header the task receives (Access Control spec — *Enforcement* item 6). The
ALB forwards `Host` unchanged; keep the HTTPS listener on 443 and serve the
dashboard only at `<dashboardHostname>`, or account edits return `403`.

## 7. Sign-in setup: before SSO, enabling SSO, password sign-in off

Per the [Access Control spec](../specs/2026-11-10-access-control.md) -
*Pre-SSO mode* and *Password users* (4R.4). The in-app steps are in
[auth-setup.md](auth-setup.md) - *Pre-SSO setup, enabling SSO later and
turning password sign-in off*.

**Before SSO (Pre-SSO `prod`).** Leave `entraClientId` and `entraIssuer`
unset and set `masterUsername`; synth requires it and omits the Entra
client-secret entry (Platform spec - *Inputs*). Create these SSM SecureStrings
by hand: `/llm-usage-lens/<env>/app/auth-secret` (required in every
environment; startup fails without `AUTH_SECRET`),
`/llm-usage-lens/<env>/auth/master-password-hash`. No TOTP secret is needed
(Access Control D38, 2026-11-27), and since 2026-12-01 the stack no longer
wires `/llm-usage-lens/<env>/auth/master-totp-secret`: on an existing
deployment, delete that parameter by hand only after the redeployed task
definition is running and healthy (Platform spec - *Runtime*). Skip the Entra client-secret
parameter of section 4. After the deploy, sign in as the master user and
create the first password `internal-admin` (Settings, Password users).

**Enabling SSO later.** Configuration only: create the
`/llm-usage-lens/<env>/app/entra-client-secret` parameter, pass
`entraClientId` and `entraIssuer` (both, never one), redeploy the
DashboardServiceStack (section 6, step 3), and register the redirect URI
(section 4). Then bind password users to Entra and follow the auth guide.

**Turning password sign-in off.** An in-app step, not a deploy: once Entra
is configured and every user is bound, an `internal-admin` turns off
Settings, password sign-in (it needs a sign-in within 15 minutes and cannot be
turned off while Entra is not configured). Keep the master user as
break-glass.

## 8. Undeploy

See [operations.md](operations.md) - *Deploy and undeploy*. The FoundationStack
retains the table and CMK by design. Turn the table's deletion protection off
first (it is on), then delete the table by hand.

## 9. Deploy workflow variables

The deploy workflow runs only from `main` (it refuses any other ref). Its
variables, one per CDK key, are listed in
[github-deploy.md](github-deploy.md) §2; an optional variable is passed only
when set, and `BASE_PATH` is also the image's `NEXT_PUBLIC_BASE_PATH` build
argument.
