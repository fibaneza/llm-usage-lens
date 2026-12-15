import { fileURLToPath } from "node:url";

import { ArnFormat, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sns from "aws-cdk-lib/aws-sns";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";
import { ACCOUNTS_GSI1PK, GSI1_NAME, SYSTEM_PK } from "@llm-usage-lens/shared";

import { ssmPrefix } from "./inputs";
import type { AppEnv, CollectorInputs } from "./inputs";

// Source: docs/specs/2026-11-10-platform.md - "Created resources"
// (CollectorStack) and "Data isolation" (Collector row);
// docs/specs/2026-05-15-system-architecture.md - "IAM Architecture",
// "Lambda Configuration", "Infrastructure as Code"; implementation-phases -
// Round 5, unit CL5 (synth only: runs never deploy). Like the
// DashboardServiceStack, it reads FoundationStack values through SSM
// parameter names, never CloudFormation exports.

export type CollectorStackProps = StackProps &
  CollectorInputs & {
    appEnv: AppEnv;
    alarmTopicArn: string;
    // CR-D7: DAILY_ROLLUP_RETENTION_DAYS (30 to 3650); unset keeps the
    // collector's default of 365.
    rollupRetentionDays?: number;
  };

/**
 * The collector role's fixed name. The FoundationStack's table resource
 * policy and key policy match it by ARN before this stack exists.
 */
export function collectorRoleName(env: AppEnv): string {
  return `llm-usage-lens-${env}-collector`;
}

const repoPath = (relative: string) =>
  fileURLToPath(new URL(`../../${relative}`, import.meta.url));

// Partition keys the collector writes (Rule 20; Platform - Data isolation):
// the DailyRollup items under ACCT#* and the SyncStatus item under SYSTEM.
const WRITE_LEADING_KEYS = ["ACCT#*", SYSTEM_PK];
const READ_LEADING_KEYS = ["ACCT#*"];

export class CollectorStack extends Stack {
  constructor(scope: Construct, id: string, props: CollectorStackProps) {
    super(scope, id, props);
    const prefix = ssmPrefix(props.appEnv);
    const functionName = collectorRoleName(props.appEnv);

    const infraParam = (name: string) =>
      ssm.StringParameter.valueForStringParameter(
        this,
        `${prefix}/infra/${name}`,
      );
    const tableName = infraParam("table-name");
    const tableArn = infraParam("table-arn");
    const key = kms.Key.fromKeyArn(this, "Cmk", infraParam("kms-key-arn"));

    // The FoundationStack's key policy lets CloudWatch Logs use the CMK for
    // /llm-usage-lens/* groups. The stack owns the group, so the role needs
    // no logs:CreateLogGroup. Operational logs only (no audit record), so the
    // group goes with the stack: a retained group with this fixed name would
    // block the next deploy.
    const logGroup = new logs.LogGroup(this, "CollectorLogs", {
      logGroupName: `${prefix}/collector`,
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: key,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const role = new iam.Role(this, "CollectorRole", {
      roleName: collectorRoleName(props.appEnv),
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
      description: "LLM Usage Lens hourly Bedrock cost collector",
    });
    for (const statement of this.roleStatements(props, {
      tableArn,
      keyArn: key.keyArn,
      logGroupArn: logGroup.logGroupArn,
    })) {
      role.addToPrincipalPolicy(statement);
    }

    const fn = new nodejs.NodejsFunction(this, "Collector", {
      functionName,
      entry: repoPath("apps/collector/src/lambda.ts"),
      handler: "handler",
      projectRoot: repoPath(""),
      depsLockFilePath: repoPath("pnpm-lock.yaml"),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(5),
      // The stale-run guard (implementation-phases - CL5 Verify): two hourly
      // runs never overlap.
      reservedConcurrentExecutions: 1,
      // The next hourly run re-collects yesterday and today, so a retry adds
      // only Cost Explorer and CloudTrail Lake charges.
      retryAttempts: 0,
      role,
      logGroup,
      loggingFormat: lambda.LoggingFormat.JSON,
      // AWS_REGION is set by Lambda itself; loadConfig refuses any region
      // but COLLECTOR_REGION (T-CL19).
      environment: {
        DYNAMODB_TABLE_NAME: tableName,
        // Each optional (Platform - Inputs, SC-D6, SC-D7).
        ...(props.costExplorerRoleArn
          ? { COST_EXPLORER_ROLE_ARN: props.costExplorerRoleArn }
          : {}),
        ...(props.eventDataStoreId
          ? { EVENT_DATA_STORE_ID: props.eventDataStoreId }
          : {}),
        ...(props.rollupRetentionDays !== undefined
          ? { DAILY_ROLLUP_RETENTION_DAYS: String(props.rollupRetentionDays) }
          : {}),
      },
      bundling: {
        format: nodejs.OutputFormat.CJS,
        target: "node24",
        minify: true,
        // The workspace package and the SDK are inlined: workspace:* cannot be
        // resolved at runtime (System Architecture - Monorepo bundling), and
        // the bundle pins the SDK version the tests ran against.
        externalModules: [],
      },
    });

    const schedule = new events.Rule(this, "HourlySchedule", {
      description: "Runs the Bedrock cost collector on every UTC hour",
      schedule: events.Schedule.cron({ minute: "0" }),
      targets: [new targets.LambdaFunction(fn)],
    });

    const alarmAction = new cwActions.SnsAction(
      sns.Topic.fromTopicArn(this, "AlarmTopic", props.alarmTopicArn),
    );
    const hourly = { period: Duration.hours(1), statistic: "Sum" };
    const alarms: [string, cloudwatch.IMetric, string][] = [
      [
        "CollectorErrorsAlarm",
        fn.metricErrors(hourly),
        "The Bedrock cost collector run failed (Lambda Errors).",
      ],
      [
        "CollectorScheduleFailedAlarm",
        new cloudwatch.Metric({
          namespace: "AWS/Events",
          metricName: "FailedInvocations",
          dimensionsMap: { RuleName: schedule.ruleName },
          ...hourly,
        }),
        "EventBridge could not invoke the Bedrock cost collector.",
      ],
    ];
    // CR-D4: the run's own log lines (stdout-logger: one JSON object per line,
    // Lambda's JSON log format passes it through), addressed like the
    // user-sync filter by `$.event`.
    const metricNamespace = `LlmUsageLens/${props.appEnv}`;
    logGroup.addMetricFilter("CollectorRunSucceededFilter", {
      filterPattern: logs.FilterPattern.all(
        logs.FilterPattern.stringValue("$.event", "=", "runComplete"),
        logs.FilterPattern.any(
          logs.FilterPattern.stringValue("$.status", "=", "success"),
          logs.FilterPattern.stringValue("$.status", "=", "partial"),
        ),
      ),
      metricNamespace,
      metricName: "CollectorRunSucceeded",
      metricValue: "1",
    });
    logGroup.addMetricFilter("CollectorCostRunFailedFilter", {
      filterPattern: logs.FilterPattern.stringValue(
        "$.event",
        "=",
        "costRunFailed",
      ),
      metricNamespace,
      metricName: "CollectorCostRunFailed",
      metricValue: "1",
    });
    new cloudwatch.Alarm(this, "CollectorNoSuccessfulRunAlarm", {
      alarmDescription:
        "The Bedrock cost collector logged no successful run for 3 hours.",
      metric: new cloudwatch.Metric({
        namespace: metricNamespace,
        metricName: "CollectorRunSucceeded",
        ...hourly,
      }),
      threshold: 1,
      evaluationPeriods: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    }).addAlarmAction(alarmAction);
    new cloudwatch.Alarm(this, "CollectorCostRunFailedAlarm", {
      alarmDescription:
        "Cost Explorer could not be read for an account on the daily cost run.",
      metric: new cloudwatch.Metric({
        namespace: metricNamespace,
        metricName: "CollectorCostRunFailed",
        ...hourly,
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator:
        cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(alarmAction);

    for (const [alarmId, metric, description] of alarms) {
      new cloudwatch.Alarm(this, alarmId, {
        metric,
        alarmDescription: description,
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(alarmAction);
    }
  }

  // System Architecture - IAM Architecture (Lambda execution role), as
  // amended by CL5: exactly these statements and nothing else (T-CL28).
  private roleStatements(
    props: CollectorStackProps,
    arns: { tableArn: string; keyArn: string; logGroupArn: string },
  ): iam.PolicyStatement[] {
    const bedrockArn = (resource: string) =>
      this.formatArn({
        service: "bedrock",
        account: "*",
        resource,
        resourceName: "*",
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      });
    const optional: iam.PolicyStatement[] = [];
    // SC-D7: Lake statement only with a store.
    if (props.eventDataStoreId) {
      const eventDataStoreId = props.eventDataStoreId;
      optional.push(
        new iam.PolicyStatement({
          actions: ["cloudtrail:StartQuery", "cloudtrail:GetQueryResults"],
          resources: [
            this.formatArn({
              service: "cloudtrail",
              resource: "eventdatastore",
              resourceName: eventDataStoreId,
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          ],
        }),
      );
    }
    // SC-D6: assume the management-account role, or read Cost Explorer with
    // this role (neither action supports a resource-level permission).
    optional.push(
      props.costExplorerRoleArn
        ? new iam.PolicyStatement({
            actions: ["sts:AssumeRole"],
            resources: [props.costExplorerRoleArn],
          })
        : new iam.PolicyStatement({
            actions: ["ce:GetCostAndUsage", "ce:GetDimensionValues"],
            resources: ["*"],
          }),
    );
    return [
      ...optional,
      // GetMetricData and ListMetrics support no resource-level permission.
      new iam.PolicyStatement({
        actions: ["cloudwatch:GetMetricData", "cloudwatch:ListMetrics"],
        resources: ["*"],
      }),
      // Profile ARN to model (audit A2, item 1) and the service tag
      // (Inference profile tag resolution). Member accounts own the
      // profiles, so the account is a wildcard; the region is not (Rule 50.7).
      new iam.PolicyStatement({
        actions: ["bedrock:GetInferenceProfile", "bedrock:ListTagsForResource"],
        resources: [
          bedrockArn("application-inference-profile"),
          bedrockArn("inference-profile"),
        ],
      }),
      // CR-D1: ListInferenceProfiles has no resource-level permission.
      new iam.PolicyStatement({
        actions: ["bedrock:ListInferenceProfiles"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        actions: ["bedrock:GetProvisionedModelThroughput"],
        resources: [bedrockArn("provisioned-model")],
      }),
      new iam.PolicyStatement({
        actions: ["dynamodb:PutItem", "dynamodb:BatchWriteItem"],
        resources: [arns.tableArn],
        conditions: {
          "ForAllValues:StringLike": {
            "dynamodb:LeadingKeys": WRITE_LEADING_KEYS,
          },
        },
      }),
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:Query"],
        resources: [arns.tableArn],
        conditions: {
          "ForAllValues:StringLike": {
            "dynamodb:LeadingKeys": READ_LEADING_KEYS,
          },
        },
      }),
      // CL6-D2: the registry read is a Query on the accounts index, limited
      // to the ACCOUNTS partition; no Scan. ForAllValues passes when the key
      // is absent, so Null = false requires it.
      new iam.PolicyStatement({
        actions: ["dynamodb:Query"],
        resources: [`${arns.tableArn}/index/${GSI1_NAME}`],
        conditions: {
          "ForAllValues:StringLike": {
            "dynamodb:LeadingKeys": [ACCOUNTS_GSI1PK],
          },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }),
      // CL6-D1: the migration-marker GetItem, limited to the SYSTEM partition.
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem"],
        resources: [arns.tableArn],
        conditions: {
          "ForAllValues:StringLike": {
            "dynamodb:LeadingKeys": [SYSTEM_PK],
          },
        },
      }),
      // The table is encrypted with the CMK (Platform - Data isolation,
      // Encryption key); DynamoDB uses the key on the role's behalf.
      new iam.PolicyStatement({
        actions: ["kms:Decrypt", "kms:GenerateDataKey"],
        resources: [arns.keyArn],
      }),
      new iam.PolicyStatement({
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [arns.logGroupArn],
      }),
    ];
  }
}
