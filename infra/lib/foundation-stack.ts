import { Annotations, ArnFormat, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as cr from "aws-cdk-lib/custom-resources";
import type { Construct } from "constructs";
import {
  GSI1_NAME,
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
  TABLE_NAME_DEFAULT,
} from "@llm-usage-lens/shared";

import { collectorRoleName } from "./collector-stack";
import { executionRoleName, taskRoleName } from "./dashboard-service/task";
import { ssmPrefix } from "./inputs";
import type { AppEnv } from "./inputs";

// Source: docs/specs/2026-11-10-platform.md — "Created resources" (FoundationStack:
// shared, stateful) and "IaC layout" (values shared through SSM, never exports).

export type FoundationStackProps = StackProps & {
  appEnv: AppEnv;
  opsRoleArn?: string;
  dynamodbVpcEndpointId?: string;
  /**
   * The collector inputs are set (unit CL5): the collector role joins the
   * table resource policy and the CMK's key-use grant.
   */
  collector?: boolean;
};

const TABLE_DATA_ACTIONS = [
  "dynamodb:GetItem",
  "dynamodb:BatchGetItem",
  "dynamodb:Query",
  "dynamodb:Scan",
  "dynamodb:PutItem",
  "dynamodb:UpdateItem",
  "dynamodb:DeleteItem",
  "dynamodb:BatchWriteItem",
  "dynamodb:ConditionCheckItem",
  "dynamodb:PartiQLSelect",
  "dynamodb:PartiQLInsert",
  "dynamodb:PartiQLUpdate",
  "dynamodb:PartiQLDelete",
  "dynamodb:ExportTableToPointInTime",
  "dynamodb:RestoreTableToPointInTime",
];

// Administration only: the account root may manage the key but never use it
// (Platform spec — "Data isolation").
const KEY_ADMIN_ACTIONS = [
  "kms:Create*",
  "kms:Describe*",
  "kms:Enable*",
  "kms:List*",
  "kms:Put*",
  "kms:Update*",
  "kms:Revoke*",
  "kms:Disable*",
  "kms:Get*",
  "kms:Delete*",
  "kms:TagResource",
  "kms:UntagResource",
  "kms:ScheduleKeyDeletion",
  "kms:CancelKeyDeletion",
];

export function registryMarkerRoleName(env: AppEnv): string {
  return `llm-usage-lens-${env}-registry-marker`;
}

export class FoundationStack extends Stack {
  constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, { ...props, terminationProtection: true });
    const prefix = `${ssmPrefix(props.appEnv)}/infra`;

    const roleArn = (name: string) =>
      this.formatArn({
        service: "iam",
        region: "",
        resource: "role",
        resourceName: name,
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      });
    const taskRoleArn = roleArn(taskRoleName(props.appEnv));
    const executionRoleArn = roleArn(executionRoleName(props.appEnv));
    // The marker writer joins both lists below (Data Model PB-D6).
    const markerRoleArn = roleArn(registryMarkerRoleName(props.appEnv));
    const { opsRoleArn, dynamodbVpcEndpointId } = props;
    const collectorRoleArns =
      props.collector === true
        ? [roleArn(collectorRoleName(props.appEnv))]
        : [];

    if (props.appEnv === "prod" && opsRoleArn === undefined) {
      Annotations.of(this).addWarning(
        "opsRoleArn is not set: the table resource policy leaves no operator principal for data repair or restore.",
      );
    }

    const key = new kms.Key(this, "Cmk", {
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            principals: [new iam.AccountRootPrincipal()],
            actions: KEY_ADMIN_ACTIONS,
            resources: ["*"],
          }),
          new iam.PolicyStatement({
            principals: [new iam.AccountRootPrincipal()],
            actions: ["kms:Decrypt", "kms:GenerateDataKey"],
            resources: ["*"],
            conditions: {
              ArnEquals: {
                "aws:PrincipalArn": [
                  taskRoleArn,
                  ...collectorRoleArns,
                  markerRoleArn,
                ],
              },
            },
          }),
          new iam.PolicyStatement({
            principals: [new iam.AccountRootPrincipal()],
            actions: ["kms:Encrypt", "kms:GenerateDataKey"],
            resources: ["*"],
            conditions: {
              StringEquals: {
                "kms:ViaService": `ssm.${this.region}.amazonaws.com`,
              },
            },
          }),
          new iam.PolicyStatement({
            principals: [new iam.AccountRootPrincipal()],
            actions: ["kms:Decrypt"],
            resources: ["*"],
            conditions: {
              ArnEquals: { "aws:PrincipalArn": executionRoleArn },
              StringEquals: {
                "kms:ViaService": `ssm.${this.region}.amazonaws.com`,
              },
            },
          }),
        ],
      }),
    });
    // CloudWatch Logs encrypts the audit log group with this key
    // (Platform spec — DashboardServiceStack audit log group).
    key.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [
          new iam.ServicePrincipal(`logs.${this.region}.amazonaws.com`),
        ],
        actions: ["kms:Encrypt*", "kms:Decrypt*", "kms:GenerateDataKey*"],
        resources: ["*"],
        conditions: {
          ArnLike: {
            "kms:EncryptionContext:aws:logs:arn": `arn:${this.partition}:logs:${this.region}:${this.account}:log-group:/llm-usage-lens/*`,
          },
        },
      }),
    );

    const table = new dynamodb.Table(this, "Table", {
      tableName: TABLE_NAME_DEFAULT,
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: key,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: "expiresAt",
      removalPolicy: RemovalPolicy.RETAIN,
      deletionProtection: true,
      resourcePolicy: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            effect: iam.Effect.DENY,
            principals: [new iam.AnyPrincipal()],
            actions: TABLE_DATA_ACTIONS,
            resources: ["*"],
            conditions: {
              ArnNotEquals: {
                "aws:PrincipalArn": [
                  taskRoleArn,
                  ...collectorRoleArns,
                  markerRoleArn,
                  ...(opsRoleArn !== undefined ? [opsRoleArn] : []),
                ],
              },
            },
          }),
          ...(dynamodbVpcEndpointId !== undefined
            ? [
                new iam.PolicyStatement({
                  effect: iam.Effect.DENY,
                  principals: [new iam.AnyPrincipal()],
                  actions: TABLE_DATA_ACTIONS,
                  resources: ["*"],
                  conditions: {
                    ArnEquals: { "aws:PrincipalArn": taskRoleArn },
                    StringNotEquals: {
                      "aws:SourceVpce": dynamodbVpcEndpointId,
                    },
                  },
                }),
              ]
            : []),
        ],
      }),
    });
    table.addGlobalSecondaryIndex({
      indexName: GSI1_NAME,
      partitionKey: { name: "gsi1pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "gsi1sk", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // Registry marker (Data Model PB-D6; Platform — Data isolation): a
    // one-shot, create-only PutItem under its own least-privilege role.
    const markerRole = new iam.Role(this, "RegistryMarkerRole", {
      roleName: registryMarkerRoleName(props.appEnv),
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
    });
    const markerLogGroup = new logs.LogGroup(this, "RegistryMarkerLogGroup", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const markerPolicy = new iam.Policy(this, "RegistryMarkerPolicy", {
      roles: [markerRole],
      statements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem"],
          resources: [table.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": [SYSTEM_PK],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["kms:Decrypt", "kms:GenerateDataKey"],
          resources: [key.keyArn],
        }),
        new iam.PolicyStatement({
          actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
          resources: [markerLogGroup.logGroupArn],
        }),
      ],
    });
    const marker = new cr.AwsCustomResource(this, "RegistryMarker", {
      role: markerRole,
      logGroup: markerLogGroup,
      installLatestAwsSdk: false,
      onCreate: {
        service: "DynamoDB",
        action: "putItem",
        parameters: {
          TableName: table.tableName,
          Item: {
            PK: { S: SYSTEM_PK },
            SK: { S: MIGRATION_ACCOUNT_REGISTRY_SK },
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
        ignoreErrorCodesMatching: "ConditionalCheckFailedException",
        physicalResourceId: cr.PhysicalResourceId.of("registry-marker"),
      },
    });
    marker.node.addDependency(markerPolicy);
    marker.node.addDependency(table);

    const cluster = new ecs.CfnCluster(this, "Cluster", {
      clusterSettings: [{ name: "containerInsights", value: "enabled" }],
    });

    const repository = new ecr.Repository(this, "Repository", {
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      lifecycleRules: [{ maxImageCount: 30 }],
    });

    const published: Record<string, string> = {
      "table-name": table.tableName,
      "table-arn": table.tableArn,
      "kms-key-arn": key.keyArn,
      "cluster-name": cluster.ref,
      "repository-name": repository.repositoryName,
    };
    for (const [name, value] of Object.entries(published)) {
      new ssm.StringParameter(this, `Param-${name}`, {
        parameterName: `${prefix}/${name}`,
        stringValue: value,
      });
    }
  }
}
