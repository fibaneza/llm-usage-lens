import type { App } from "aws-cdk-lib";
import { COLLECTOR_REGION } from "@llm-usage-lens/shared";

import { CollectorStack } from "./collector-stack";
import { DashboardServiceStack } from "./dashboard-service-stack";
import { FoundationStack } from "./foundation-stack";
import { parseAppInputs } from "./inputs";

// Source: docs/specs/2026-11-10-platform.md — "IaC layout", "Region". The
// DashboardServiceStack reads FoundationStack values only through SSM parameter names (no
// CloudFormation exports); the explicit dependency fixes the deploy order.
export function buildApp(
  app: App,
  context: Record<string, unknown>,
): {
  infra: FoundationStack;
  app: DashboardServiceStack;
  collector?: CollectorStack;
} {
  const inputs = parseAppInputs(context);
  const env = { account: inputs.account, region: COLLECTOR_REGION };
  const infra = new FoundationStack(app, `LlmUsageLens-${inputs.env}-Infra`, {
    stackName: `LlmUsageLens-${inputs.env}-Infra`,
    appEnv: inputs.env,
    opsRoleArn: inputs.opsRoleArn,
    dynamodbVpcEndpointId: inputs.dynamodbVpcEndpointId,
    collector: inputs.collector !== undefined,
    env,
  });
  const appStack = new DashboardServiceStack(
    app,
    `LlmUsageLens-${inputs.env}-App`,
    {
      stackName: `LlmUsageLens-${inputs.env}-App`,
      inputs,
      env,
    },
  );
  appStack.addStackDependency(infra);
  if (inputs.collector === undefined) return { infra, app: appStack };

  // Platform spec - IaC layout: FoundationStack -> CollectorStack (unit CL5;
  // synthesised only, deploying is the user's action).
  const collector = new CollectorStack(
    app,
    `LlmUsageLens-${inputs.env}-Collector`,
    {
      stackName: `LlmUsageLens-${inputs.env}-Collector`,
      appEnv: inputs.env,
      ...inputs.collector,
      alarmTopicArn: inputs.alarmTopicArn,
      env,
    },
  );
  collector.addStackDependency(infra);
  return { infra, app: appStack, collector };
}
