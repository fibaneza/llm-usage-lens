import { BedrockClient } from "@aws-sdk/client-bedrock";
import { CloudTrailClient } from "@aws-sdk/client-cloudtrail";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient } from "@aws-sdk/client-cost-explorer";
import { getDefaultRoleAssumer, STSClient } from "@aws-sdk/client-sts";
import type { CostExplorerClientConfig } from "@aws-sdk/client-cost-explorer";

import type { CollectorConfig } from "../config";

// Source: System Architecture - Region (the Cost Explorer API is served only
// from us-east-1) and Rule 50.1: no credential option, the default chain only.
const COST_EXPLORER_REGION = "us-east-1";

type AwsCredentialIdentityProvider = Extract<
  NonNullable<CostExplorerClientConfig["credentials"]>,
  (...args: never[]) => unknown
>;
type AwsCredentialIdentity = Awaited<ReturnType<AwsCredentialIdentityProvider>>;

const ROLE_SESSION_NAME = "llm-usage-lens-collector";
const REFRESH_WINDOW_MS = 5 * 60 * 1000;

export type AssumeRoleParams = {
  roleArn: string;
  roleSessionName: string;
  region: string;
};

// System Architecture - Lambda Collector Flow: assume CostExplorerReadRole in
// the management account. Source credentials are the default chain (Rule 50.1);
// the result is cached and re-assumed within five minutes of expiry.
export function stsAssumeRole(
  params: AssumeRoleParams,
): AwsCredentialIdentityProvider {
  const sts = new STSClient({ region: params.region });
  const assume = getDefaultRoleAssumer({ region: params.region });
  let cached: AwsCredentialIdentity | undefined;
  return async () => {
    if (
      cached?.expiration &&
      cached.expiration.getTime() - Date.now() > REFRESH_WINDOW_MS
    ) {
      return cached;
    }
    const source = await sts.config.credentials();
    cached = await assume(source, {
      RoleArn: params.roleArn,
      RoleSessionName: params.roleSessionName,
    });
    return cached;
  };
}

export function createAwsClients(
  config: CollectorConfig,
  deps: {
    assumeRole?: (params: AssumeRoleParams) => AwsCredentialIdentityProvider;
  } = {},
) {
  const assumeRole = deps.assumeRole ?? stsAssumeRole;
  return {
    // Without the role, the collector's own credentials (Platform - SC-D6).
    costExplorer: new CostExplorerClient({
      region: COST_EXPLORER_REGION,
      ...(config.costExplorerRoleArn
        ? {
            credentials: assumeRole({
              roleArn: config.costExplorerRoleArn,
              roleSessionName: ROLE_SESSION_NAME,
              region: COST_EXPLORER_REGION,
            }),
          }
        : {}),
    }),
    cloudWatch: new CloudWatchClient({ region: config.region }),
    cloudTrail: new CloudTrailClient({ region: config.region }),
    bedrock: new BedrockClient({ region: config.region }),
  };
}
