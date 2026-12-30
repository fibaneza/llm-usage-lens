// Source: docs/specs/2026-11-10-platform.md - "Created resources"
// (CollectorStack) and "Data isolation" (Collector row); System Architecture -
// "IAM Architecture", "Lambda Configuration", "Infrastructure as Code";
// implementation-phases - Round 5, unit CL5 (T-CL28, T-CL29). Placeholder ids
// only (Rule 50.9).
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { CollectorStack, collectorRoleName } from "../lib/collector-stack";

import { ACCOUNT, REGION, TOPIC_ARN, actionsOf } from "./support";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- CFN template JSON is untyped

export const CE_ROLE_ARN =
  "arn:aws:iam::111122223333:role/CostExplorerReadRole";
export const EVENT_DATA_STORE_ID = "00000000-0000-0000-0000-000000000000";

// Skips esbuild here; the bundle itself is T-CL30 (collector-bundle.test.ts).
export function synthCollector(
  env: "dev" | "prod" = "dev",
  inputs: {
    costExplorerRoleArn?: string;
    eventDataStoreId?: string;
    rollupRetentionDays?: number;
  } = {
    costExplorerRoleArn: CE_ROLE_ARN,
    eventDataStoreId: EVENT_DATA_STORE_ID,
  },
): Template {
  const app = new App({ context: { "aws:cdk:bundling-stacks": [] } });
  const stack = new CollectorStack(app, "Collector", {
    appEnv: env,
    ...inputs,
    alarmTopicArn: TOPIC_ARN,
    env: { account: ACCOUNT, region: REGION },
  });
  return Template.fromStack(stack);
}

function roleStatements(t: Template): Json[] {
  return Object.values(t.findResources("AWS::IAM::Policy")).flatMap(
    (res) => (res.Properties as Json).PolicyDocument.Statement as Json[],
  );
}

const leadingKeys = (st: Json): unknown =>
  st.Condition?.["ForAllValues:StringLike"]?.["dynamodb:LeadingKeys"];

// The exact list (System Architecture - IAM Architecture, amended by CL5): no
// logs:CreateLogGroup (the stack owns the group), the two A2 Bedrock reads,
// the CMK for the encrypted table.
const EXPECTED_ACTIONS = [
  "bedrock:GetInferenceProfile",
  "bedrock:GetProvisionedModelThroughput",
  "bedrock:ListInferenceProfiles",
  "bedrock:ListTagsForResource",
  "cloudtrail:GetQueryResults",
  "cloudtrail:StartQuery",
  "cloudwatch:GetMetricData",
  "cloudwatch:ListMetrics",
  "dynamodb:BatchWriteItem",
  "dynamodb:GetItem",
  "dynamodb:PutItem",
  "dynamodb:Query",
  "kms:Decrypt",
  "kms:GenerateDataKey",
  "logs:CreateLogStream",
  "logs:PutLogEvents",
  "sts:AssumeRole",
].sort();

describe.each(["dev", "prod"] as const)("CollectorStack role (%s)", (env) => {
  const template = synthCollector(env);
  const statements = roleStatements(template);

  it("T-CL28: has a fixed name and is assumable by Lambda only", () => {
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: collectorRoleName(env),
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Effect: "Allow",
            Action: "sts:AssumeRole",
            Principal: { Service: "lambda.amazonaws.com" },
          }),
        ],
      },
    });
    expect(collectorRoleName(env)).toBe(`llm-usage-lens-${env}-collector`);
    const [role] = Object.values(template.findResources("AWS::IAM::Role"));
    expect((role?.Properties as Json).ManagedPolicyArns).toBeUndefined();
    expect(Object.keys(template.findResources("AWS::IAM::Role"))).toHaveLength(
      1,
    );
  });

  it("T-CL28: grants exactly the listed actions, all Allow, no wildcard action", () => {
    const actions = [...new Set(statements.flatMap(actionsOf))].sort();
    expect(actions).toEqual(EXPECTED_ACTIONS);
    for (const st of statements) expect(st.Effect).toBe("Allow");
    expect(actions.some((a) => a.includes("*"))).toBe(false);
  });

  it("T-CR1-1 CR-D1: bedrock:ListInferenceProfiles is granted on * only (no resource-level permission)", () => {
    const list = statements.filter((st) =>
      actionsOf(st).includes("bedrock:ListInferenceProfiles"),
    );
    expect(list).toHaveLength(1);
    expect((list[0] as Json).Resource).toBe("*");
    expect(actionsOf(list[0] as Json).sort()).toEqual([
      "bedrock:ListInferenceProfiles",
    ]);
  });

  it("T-CL28: writes only ACCT#* and SYSTEM", () => {
    const writes = statements.filter((st) =>
      actionsOf(st).some((a) =>
        ["dynamodb:PutItem", "dynamodb:BatchWriteItem"].includes(a),
      ),
    );
    expect(writes).toHaveLength(1);
    expect(actionsOf(writes[0] as Json).sort()).toEqual([
      "dynamodb:BatchWriteItem",
      "dynamodb:PutItem",
    ]);
    expect(leadingKeys(writes[0] as Json)).toEqual(["ACCT#*", "SYSTEM"]);
  });

  // SEC: T-CL28, T-CL33, CL6-D1, CL6-D2, Platform - Data isolation (Collector row).
  it("T-CL28/T-CL33 CL6-D1/D2: every GetItem/Query statement is leading-key bound; exactly three, table vs index never mixed", () => {
    const reads = statements.filter((st) =>
      actionsOf(st).some((a) =>
        ["dynamodb:GetItem", "dynamodb:Query"].includes(a),
      ),
    );
    const shape = reads.map((st) => {
      const resource = JSON.stringify(st.Resource);
      const onIndex = resource.includes("index/");
      if (onIndex) expect(resource.includes("index/GSI1")).toBe(true);
      const resources = ([] as unknown[]).concat(st.Resource);
      const kinds = new Set(
        resources.map((r) =>
          JSON.stringify(r).includes("index/") ? "index/GSI1" : "table",
        ),
      );
      expect(kinds.size).toBe(1); // no statement mixes table and index
      expect(leadingKeys(st)).toBeDefined();
      return {
        kind: onIndex ? "index/GSI1" : "table",
        actions: actionsOf(st).sort(),
        leadingKeys: leadingKeys(st),
      };
    });
    const byKey = (a: { kind: string; leadingKeys: unknown }) =>
      `${a.kind}|${JSON.stringify(a.leadingKeys)}`;
    expect(shape.sort((a, b) => byKey(a).localeCompare(byKey(b)))).toEqual(
      [
        {
          kind: "table",
          actions: ["dynamodb:GetItem", "dynamodb:Query"],
          leadingKeys: ["ACCT#*"],
        },
        {
          kind: "index/GSI1",
          actions: ["dynamodb:Query"],
          leadingKeys: ["ACCOUNTS"],
        },
        {
          kind: "table",
          actions: ["dynamodb:GetItem"],
          leadingKeys: ["SYSTEM"],
        },
      ].sort((a, b) => byKey(a).localeCompare(byKey(b))),
    );
  });

  it("T-CL33: no statement grants dynamodb:Scan (CL6-D4)", () => {
    expect(
      statements.filter((st) => actionsOf(st).includes("dynamodb:Scan")),
    ).toHaveLength(0);
  });

  // SEC: CL6-D2 - a Query with no LeadingKeys key condition is denied.
  it("T-CL33 CL6-D2: the index Query statement requires dynamodb:LeadingKeys to be present (Null = false)", () => {
    const onIndex = statements.filter((st) =>
      JSON.stringify(st.Resource).includes("index/GSI1"),
    );
    expect(onIndex).toHaveLength(1);
    expect(onIndex[0]?.Condition?.Null?.["dynamodb:LeadingKeys"]).toBe("false");
  });

  it("T-CL28: assumes only the Cost Explorer role", () => {
    const assume = statements.filter((st) =>
      actionsOf(st).includes("sts:AssumeRole"),
    );
    expect(assume).toHaveLength(1);
    expect(assume[0]?.Resource).toBe(CE_ROLE_ARN);
  });

  it("T-CL28: queries only the named CloudTrail Lake event data store", () => {
    const lake = statements.find((st) =>
      actionsOf(st).includes("cloudtrail:StartQuery"),
    ) as Json;
    expect(JSON.stringify(lake.Resource)).toContain(
      `eventdatastore/${EVENT_DATA_STORE_ID}`,
    );
  });

  // implementation-phases - CR1, CR-D1 amends T-CL28: ListInferenceProfiles
  // takes no resource-level permission, so its `*` statement (that action
  // alone) is asserted by T-CR1-1 and left out here.
  it("T-CL28 (amended by CR-D1): Bedrock reads other than ListInferenceProfiles are limited to Sydney profile and provisioned-model ARNs", () => {
    const bedrock = statements.filter(
      (st) =>
        actionsOf(st).some((a) => a.startsWith("bedrock:")) &&
        !actionsOf(st).includes("bedrock:ListInferenceProfiles"),
    );
    expect(bedrock.length).toBeGreaterThan(0);
    const resources = JSON.stringify(bedrock.map((st) => st.Resource));
    expect(resources).not.toMatch(/"\*"/);
    expect(resources).toContain(`bedrock:${REGION}:`);
    expect(resources).not.toMatch(/bedrock:(?!ap-southeast-2)[a-z0-9-]+:/);
  });

  it("T-CL28: writes logs only to its own log group", () => {
    const logsSt = statements.find((st) =>
      actionsOf(st).includes("logs:PutLogEvents"),
    ) as Json;
    expect(JSON.stringify(logsSt.Resource)).toContain("CollectorLogs");
  });
});

describe.each(["dev", "prod"] as const)(
  "CollectorStack function (%s)",
  (env) => {
    const template = synthCollector(env);

    it("T-CL29: 5-minute timeout, 512 MB, reserved concurrency 1, Node.js 26 (System Architecture - Runtime)", () => {
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: `llm-usage-lens-${env}-collector`,
        Timeout: 300,
        MemorySize: 512,
        ReservedConcurrentExecutions: 1,
        Runtime: "nodejs26.x",
        Architectures: ["arm64"],
      });
    });

    it("T-CL29: an hourly schedule on the hour targets the function", () => {
      template.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "cron(0 * * * ? *)",
        State: "ENABLED",
        Targets: [
          Match.objectLike({
            Arn: {
              "Fn::GetAtt": [Match.stringLikeRegexp("^Collector"), "Arn"],
            },
          }),
        ],
      });
    });

    it("T-CL29: a failed run is not retried; the next hour re-collects both days", () => {
      template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
        MaximumRetryAttempts: 0,
      });
    });

    it("T-CL29: the failure alarms go to the existing topic; no topic is created", () => {
      const alarms = Object.values(
        template.findResources("AWS::CloudWatch::Alarm"),
      ).map((a) => a.Properties as Json);
      const byMetric = (name: string) =>
        alarms.find((a) => a.MetricName === name);
      expect(byMetric("Errors")?.Namespace).toBe("AWS/Lambda");
      expect(byMetric("FailedInvocations")?.Namespace).toBe("AWS/Events");
      for (const alarm of alarms)
        expect(alarm.AlarmActions).toEqual([TOPIC_ARN]);
      template.resourceCountIs("AWS::SNS::Topic", 0);
    });

    // CR-D4 (implementation-phases - CR1), modelled on UserSyncMissingRunAlarm.
    it("T-CR1-5 CR-D4: two metric filters on the collector log group, one for runComplete success/partial and one for costRunFailed", () => {
      const filters = Object.values(
        template.findResources("AWS::Logs::MetricFilter"),
      ).map((f) => f.Properties as Json);
      expect(filters).toHaveLength(2);
      for (const f of filters) {
        expect(JSON.stringify(f.LogGroupName)).toContain("CollectorLogs");
      }
      const patterns = filters.map((f) => String(f.FilterPattern));
      expect(patterns.some((p) => p.includes("costRunFailed"))).toBe(true);
      const run = patterns.find((p) => p.includes("runComplete"));
      expect(run).toBeDefined();
      expect(run).toContain("success");
      expect(run).toContain("partial");
      expect(run).not.toContain("error");
    });

    it("T-CR1-5 CR-D4: CollectorNoSuccessfulRunAlarm is 3 hours of no run, missing data breaching, to the topic", () => {
      const alarm = Object.entries(
        template.findResources("AWS::CloudWatch::Alarm"),
      ).find(([id]) => id.startsWith("CollectorNoSuccessfulRunAlarm"))?.[1]
        .Properties as Json;
      expect(alarm).toBeDefined();
      expect(alarm.TreatMissingData).toBe("breaching");
      expect(alarm.Period * alarm.EvaluationPeriods).toBe(3 * 3600);
      expect(alarm.ComparisonOperator).toBe("LessThanThreshold");
      expect(alarm.Threshold).toBe(1);
      expect(alarm.AlarmActions).toEqual([TOPIC_ARN]);
    });

    it("T-CR1-5 CR-D4: CollectorCostRunFailedAlarm is >= 1 in an hour, missing data not breaching, to the topic", () => {
      const alarm = Object.entries(
        template.findResources("AWS::CloudWatch::Alarm"),
      ).find(([id]) => id.startsWith("CollectorCostRunFailedAlarm"))?.[1]
        .Properties as Json;
      expect(alarm).toBeDefined();
      expect(alarm.TreatMissingData).toBe("notBreaching");
      expect(alarm.Period).toBe(3600);
      expect(alarm.EvaluationPeriods).toBe(1);
      expect(alarm.ComparisonOperator).toBe("GreaterThanOrEqualToThreshold");
      expect(alarm.Threshold).toBe(1);
      expect(alarm.AlarmActions).toEqual([TOPIC_ARN]);
    });

    it("T-CL29: the configuration carries no static key or endpoint (Rule 50.1)", () => {
      template.resourceCountIs("AWS::IAM::User", 0);
      template.resourceCountIs("AWS::IAM::AccessKey", 0);
      const [fn] = Object.values(
        template.findResources("AWS::Lambda::Function"),
      );
      const variables = (fn?.Properties as Json).Environment.Variables as Json;
      expect(Object.keys(variables).sort()).toEqual([
        "COST_EXPLORER_ROLE_ARN",
        "DYNAMODB_TABLE_NAME",
        "EVENT_DATA_STORE_ID",
      ]);
      expect(variables.COST_EXPLORER_ROLE_ARN).toBe(CE_ROLE_ARN);
      expect(variables.EVENT_DATA_STORE_ID).toBe(EVENT_DATA_STORE_ID);
    });

    it("keeps its log group for three months, encrypted with the CMK", () => {
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: `/llm-usage-lens/${env}/collector`,
        RetentionInDays: 90,
        KmsKeyId: Match.anyValue(),
      });
    });
  },
);

// Platform spec - Inputs, SC-D6 and SC-D7 (unit SC1, user 2026-12-14): each
// collector input is optional on its own.
describe("CollectorStack with optional collector inputs (SC-D6, SC-D7)", () => {
  const variablesOf = (t: Template): Json => {
    const [fn] = Object.values(t.findResources("AWS::Lambda::Function"));
    return (fn?.Properties as Json).Environment.Variables as Json;
  };

  it("SC-D6: without the role, grants its own Cost Explorer reads and no sts:AssumeRole", () => {
    const t = synthCollector("dev", { eventDataStoreId: EVENT_DATA_STORE_ID });
    const statements = roleStatements(t);
    const actions = statements.flatMap(actionsOf);
    expect(actions).not.toContain("sts:AssumeRole");
    const ce = statements.filter((st) =>
      actionsOf(st).some((a) => a.startsWith("ce:")),
    );
    expect(ce).toHaveLength(1);
    expect(actionsOf(ce[0] as Json).sort()).toEqual([
      "ce:GetCostAndUsage",
      "ce:GetDimensionValues",
    ]);
    expect((ce[0] as Json).Resource).toBe("*");
    expect(variablesOf(t).COST_EXPLORER_ROLE_ARN).toBeUndefined();
  });

  it("SC-D6: with the role, grants no ce:* action to the collector role", () => {
    const actions = roleStatements(synthCollector("dev")).flatMap(actionsOf);
    expect(actions.some((a) => a.startsWith("ce:"))).toBe(false);
  });

  it("SC-D7: without the event data store, grants no CloudTrail action and sets no store id", () => {
    const t = synthCollector("dev", { costExplorerRoleArn: CE_ROLE_ARN });
    const actions = roleStatements(t).flatMap(actionsOf);
    expect(actions.some((a) => a.startsWith("cloudtrail:"))).toBe(false);
    expect(variablesOf(t).EVENT_DATA_STORE_ID).toBeUndefined();
    expect(variablesOf(t).COST_EXPLORER_ROLE_ARN).toBe(CE_ROLE_ARN);
  });

  it("T-CR1-8 CR-D7: DAILY_ROLLUP_RETENTION_DAYS is set only when rollupRetentionDays is given", () => {
    expect(variablesOf(synthCollector("dev")).DAILY_ROLLUP_RETENTION_DAYS).toBe(
      undefined,
    );
    expect(
      variablesOf(synthCollector("dev", { rollupRetentionDays: 90 }))
        .DAILY_ROLLUP_RETENTION_DAYS,
    ).toBe("90");
  });

  it("SC-D6, SC-D7: with neither, the environment holds only the table name", () => {
    expect(Object.keys(variablesOf(synthCollector("dev", {})))).toEqual([
      "DYNAMODB_TABLE_NAME",
    ]);
  });
});
