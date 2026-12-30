#!/usr/bin/env bash
# .github/scripts/aws/create-llm-usage-lens-deployer-role.sh
#
# Creates (or updates) the IAM role that the deploy workflow
# (.github/workflows/llm-usage-lens-deploy.yml) assumes through GitHub OIDC:
# llm-usage-lens-<env>-deployer. Run it once per environment, in the account
# you deploy to, with administrator credentials: AWS CloudShell works (it
# already has the AWS CLI and your sign-in), or `aws sso login` locally.
# It also creates the account's GitHub OIDC provider when it is missing.
#
# The role lives outside every stack so that the very first deploy can run
# from GitHub (Platform spec - "Deploy from GitHub", GD-D4). It can only
# assume the CDK bootstrap roles, push to this environment's image repository
# and read that repository's name; CloudFormation does the rest as the
# bootstrap roles, so bootstrap with a scoped execution policy.
#
# Usage:
#   .github/scripts/aws/create-llm-usage-lens-deployer-role.sh <dev|prod> [--owner OWNER] [--profile NAME]
#   .github/scripts/aws/create-llm-usage-lens-deployer-role.sh <dev|prod> --delete
#
# OWNER is the GitHub owner of this repository (default: read from the git
# remote `origin`). The repository name is llm-usage-lens.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE="$SCRIPT_DIR/lib/create-deployer-role.sh"
POLICY_FILE="$SCRIPT_DIR/iam/llm-usage-lens-deployer.json"

APP_ENV="${1:-}"
case "$APP_ENV" in
  dev|prod) shift ;;
  *) echo "usage: $0 <dev|prod> [--owner OWNER] [--profile NAME] [--delete]" >&2; exit 2 ;;
esac

OWNER=""
PROFILE_ARGS=()
DELETE=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --owner)   OWNER="$2"; shift 2 ;;
    --profile) PROFILE_ARGS=(--profile "$2"); shift 2 ;;
    --delete)  DELETE=true; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

ROLE_NAME="llm-usage-lens-${APP_ENV}-deployer"
REPO="llm-usage-lens"

if [[ "$DELETE" == true ]]; then
  exec "$ENGINE" --role-name "$ROLE_NAME" ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} --delete
fi

if [[ -z "$OWNER" ]]; then
  remote="$(git -C "$SCRIPT_DIR" remote get-url origin 2>/dev/null || true)"
  OWNER="$(sed -E 's#^.*github\.com[:/]([^/]+)/.*$#\1#' <<<"$remote")"
  [[ -n "$OWNER" && "$OWNER" != "$remote" ]] || { echo "Pass --owner: cannot read it from git remote origin." >&2; exit 1; }
fi

# The engine fills __ACCOUNT_ID__, __REGION__ and __PARTITION__; the
# environment token is filled here.
POLICY_TMP="$(mktemp)"
trap 'rm -f "$POLICY_TMP"' EXIT
sed -e "s|__ENV__|${APP_ENV}|g" "$POLICY_FILE" > "$POLICY_TMP"

"$ENGINE" \
  --role-name "$ROLE_NAME" \
  ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} \
  --region ap-southeast-2 \
  --owner "$OWNER" \
  --repo "$REPO" \
  --env "${APP_ENV}" \
  --workflow "$OWNER/$REPO/.github/workflows/llm-usage-lens-deploy.yml@refs/heads/main" \
  --description "Assumed by GitHub Actions via OIDC to deploy LLM Usage Lens (${APP_ENV})." \
  --policy "deploy=$POLICY_TMP"

echo ""
echo "Next: set the repository (or ${APP_ENV} environment) variable DEPLOY_ROLE_ARN to the role ARN above."
