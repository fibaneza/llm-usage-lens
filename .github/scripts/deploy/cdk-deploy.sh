#!/usr/bin/env bash
# .github/scripts/deploy/cdk-deploy.sh - run `cdk deploy` for one group of stacks
# with the full CDK context, built from the deploy workflow's variables.
#
# Usage (from the repository root, inside llm-usage-lens-deploy.yml):
#   .github/scripts/deploy/cdk-deploy.sh foundation   # Infra, then Collector when enabled
#   .github/scripts/deploy/cdk-deploy.sh dashboard    # App only
#
# Every AppInputs key is passed on every deploy, whichever stacks are deployed,
# because the three stacks share one CDK app: a FoundationStack deploy without
# the collector or opsRoleArn keys would drop those roles from the table and key
# policies (Platform spec - "Deploy from GitHub", GD-D3). An optional key whose
# variable is empty passes nothing.
#
# Reads only plain variables (no secrets). Requires APP_ENV and GITHUB_SHA.
# Source: docs/specs/2026-11-10-platform.md - "Inputs", "Deploy from GitHub".

set -euo pipefail

GROUP="${1:-}"
case "$GROUP" in
  foundation | dashboard) ;;
  *)
    echo "usage: $0 foundation|dashboard" >&2
    exit 2
    ;;
esac

: "${APP_ENV:?APP_ENV is required}"
: "${GITHUB_SHA:?GITHUB_SHA is required}"

CTX=()

# req KEY VAR: a required key; fails when the variable is empty.
req() {
  if [ -z "${!2:-}" ]; then
    echo "missing required variable $2 (CDK context key $1)" >&2
    exit 1
  fi
  CTX+=(-c "$1=${!2}")
}

# opt KEY VAR: an optional key; passes nothing when the variable is empty.
opt() {
  if [ -n "${!2:-}" ]; then
    CTX+=(-c "$1=${!2}")
  fi
  return 0
}

CTX+=(-c "env=${APP_ENV}")
CTX+=(-c "imageTag=${GITHUB_SHA}")
req account AWS_ACCOUNT_ID
req vpcId VPC_ID
req availabilityZones AVAILABILITY_ZONES
req privateSubnetIds PRIVATE_SUBNET_IDS
req certificateArn CERTIFICATE_ARN
req dashboardHostname DASHBOARD_HOSTNAME
req alarmTopicArn ALARM_TOPIC_ARN
req githubRepository GITHUB_REPOSITORY_NAME

# Load balancer: import mode when LISTENER_ARN is set, else create mode.
if [ -n "${LISTENER_ARN:-}" ]; then
  req listenerArn LISTENER_ARN
  req listenerRulePriority LISTENER_RULE_PRIORITY
  req albSecurityGroupId ALB_SECURITY_GROUP_ID
else
  req companyCidrs COMPANY_CIDRS
fi

# Sign-in: the Entra pair together, or neither (pre-SSO needs masterUsername).
if [ -n "${ENTRA_CLIENT_ID:-}" ]; then
  CTX+=(-c "entraClientId=${ENTRA_CLIENT_ID}")
  req entraIssuer ENTRA_ISSUER
fi
opt masterUsername MASTER_USERNAME

opt opsRoleArn OPS_ROLE_ARN
opt dynamodbVpcEndpointId DYNAMODB_VPC_ENDPOINT_ID
opt litellmAllowedHosts LITELLM_ALLOWED_HOSTS
opt litellmUserSyncSchedule LITELLM_USER_SYNC_SCHEDULE
opt basePath BASE_PATH

# Collector (Platform - Inputs, SC-D6 to SC-D8).
opt collectorEnabled COLLECTOR_ENABLED
opt costExplorerRoleArn COST_EXPLORER_ROLE_ARN
opt eventDataStoreId EVENT_DATA_STORE_ID
opt rollupRetentionDays ROLLUP_RETENTION_DAYS

STACKS=()
if [ "$GROUP" = "foundation" ]; then
  STACKS+=("LlmUsageLens-${APP_ENV}-Infra")
  # Same rule as parseAppInputs in infra/lib/inputs.ts.
  if [ "${COLLECTOR_ENABLED:-}" = "true" ] || [ -n "${COST_EXPLORER_ROLE_ARN:-}" ] || [ -n "${EVENT_DATA_STORE_ID:-}" ] || [ -n "${ROLLUP_RETENTION_DAYS:-}" ]; then
    STACKS+=("LlmUsageLens-${APP_ENV}-Collector")
  fi
else
  STACKS+=("LlmUsageLens-${APP_ENV}-App")
fi

echo "Deploying: ${STACKS[*]}"
pnpm --filter @llm-usage-lens/infra exec cdk deploy "${STACKS[@]}" \
  --exclusively \
  --require-approval never \
  "${CTX[@]}"
