// Source: docs/specs/2026-05-15-data-model.md - PB-D6 (the FoundationStack
// writes the account-registry marker when it creates the table); Platform
// spec - "Data isolation" rows "Who may read or write the table" and
// "Registry marker writer"; implementation-phases PB6, T-PB6-1 to T-PB6-4.
// Placeholder ids only (Rule 50.9).
import {
  MIGRATION_ACCOUNT_REGISTRY_SK,
  SYSTEM_PK,
} from "@llm-usage-lens/shared";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { FoundationStack } from "../lib/foundation-stack";

import { ACCOUNT, REGION, actionsOf } from "./support";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- CFN template JSON is untyped

function build(env: "dev" | "prod", collector: boolean): Template {
  const app = new App();
  const stack = new FoundationStack(app, "Infra", {
    appEnv: env,
    ...(collector ? { collector: true } : {}),
    env: { account: ACCOUNT, region: REGION },
  });
  return Template.fromStack(stack);
}

// A CFN string property is a literal or an Fn::Join; tokens become a placeholder.
function flatten(v: unknown): string {
  if (typeof v === "string") return v;
  const join = (v as Json)?.["Fn::Join"] as [string, unknown[]] | undefined;
  if (!join) return "<TOKEN>";
  return join[1]
    .map((p) => (typeof p === "string" ? p : "<TOKEN>"))
    .join(join[0]);
}

function customResources(t: Template): [string, Json][] {
  return Object.entries(t.findResources("Custom::AWS"));
}

function markerRole(t: Template, env: string): [string, Json] | undefined {
  return Object.entries(t.findResources("AWS::IAM::Role")).find(
    ([, r]) =>
      (r.Properties as Json).RoleName ===
      `llm-usage-lens-${env}-registry-marker`,
  );
}

function policiesOf(t: Template, roleId: string): Json[] {
  const role = t.toJSON().Resources[roleId] as Json;
  const inline = ((role.Properties.Policies as Json[] | undefined) ?? []).map(
    (p) => p.PolicyDocument as Json,
  );
  const attached = Object.values(t.findResources("AWS::IAM::Policy"))
    .filter((p) =>
      JSON.stringify((p.Properties as Json).Roles ?? []).includes(roleId),
    )
    .map((p) => (p.Properties as Json).PolicyDocument as Json);
  return [...inline, ...attached];
}

describe.each(["dev", "prod"] as const)("registry marker (%s)", (env) => {
  const t = build(env, false);

  // T-PB6-1; Data Model PB-D6
  it("T-PB6-1: one custom resource puts the marker onCreate only, conditionally", () => {
    const found = customResources(t);
    expect(found).toHaveLength(1);
    const props = (found[0] as [string, Json])[1].Properties as Json;
    const create = JSON.parse(flatten(props.Create)) as Json;
    expect(create.service).toBe("DynamoDB");
    expect(create.action).toMatch(/^putItem$/i);
    expect(create.parameters.Item.PK).toEqual({ S: SYSTEM_PK });
    expect(create.parameters.Item.SK).toEqual({
      S: MIGRATION_ACCOUNT_REGISTRY_SK,
    });
    expect(create.parameters.ConditionExpression).toBe(
      "attribute_not_exists(PK)",
    );
    expect(
      new RegExp(create.ignoreErrorCodesMatching).test(
        "ConditionalCheckFailedException",
      ),
    ).toBe(true);
    expect(props.Update).toBeUndefined();
    expect(props.Delete).toBeUndefined();
  });

  it("T-PB6-1: the Create call names the table", () => {
    const [, res] = customResources(t)[0] as [string, Json];
    const [tableId] = Object.keys(t.findResources("AWS::DynamoDB::Table"));
    expect(
      JSON.stringify(res.Properties.Create) + JSON.stringify(res.DependsOn),
    ).toContain(tableId);
  });

  // T-PB6-2; Platform - Registry marker writer
  it("T-PB6-2: fixed-name role holds only dynamodb:PutItem on the table, LeadingKeys SYSTEM", () => {
    const role = markerRole(t, env);
    expect(role).toBeDefined();
    const statements = policiesOf(t, (role as [string, Json])[0]).flatMap(
      (d) => d.Statement as Json[],
    );
    const ddb = statements.filter((st) =>
      actionsOf(st).some((a) => a.startsWith("dynamodb:")),
    );
    expect(ddb).toHaveLength(1);
    const st = ddb[0] as Json;
    expect(st.Effect).toBe("Allow");
    expect(actionsOf(st)).toEqual(["dynamodb:PutItem"]);
    const [tableId] = Object.keys(t.findResources("AWS::DynamoDB::Table"));
    const resource = JSON.stringify(st.Resource);
    expect(resource).toContain(tableId);
    expect(resource).not.toContain("/index/");
    const keys = JSON.stringify(
      Object.entries(st.Condition ?? {}).filter(([op]) =>
        /ForAllValues:StringEquals|ForAllValues:StringLike|StringEquals/.test(
          op,
        ),
      ),
    );
    expect(keys).toContain("dynamodb:LeadingKeys");
    expect(keys).toContain(SYSTEM_PK);
    expect(JSON.stringify(st.Condition)).not.toContain("#");
  });

  // T-PB6-3; Platform - Who may read or write the table / Encryption key
  describe.each([false, true])("collector inputs: %s", (collector) => {
    const tt = build(env, collector);
    const name = `llm-usage-lens-${env}-registry-marker`;

    it("T-PB6-3: the table resource policy allows the marker role past its Deny", () => {
      const [table] = Object.values(tt.findResources("AWS::DynamoDB::Table"));
      const deny = (
        (table?.Properties as Json).ResourcePolicy.PolicyDocument
          .Statement as Json[]
      ).find(
        (st) =>
          st.Effect === "Deny" &&
          st.Condition?.ArnNotEquals?.["aws:PrincipalArn"] !== undefined,
      ) as Json;
      expect(JSON.stringify(deny.Condition.ArnNotEquals)).toContain(name);
    });

    it("T-PB6-3: the CMK key-use grant names the marker role by aws:PrincipalArn", () => {
      const [key] = Object.values(tt.findResources("AWS::KMS::Key"));
      const grant = (
        (key?.Properties as Json).KeyPolicy.Statement as Json[]
      ).find(
        (st) =>
          st.Effect === "Allow" &&
          JSON.stringify(st.Condition ?? {}).includes(name),
      ) as Json;
      expect(grant).toBeDefined();
      expect(actionsOf(grant).sort()).toEqual([
        "kms:Decrypt",
        "kms:GenerateDataKey",
      ]);
      expect(JSON.stringify(grant.Principal)).toContain(":root");
      expect(JSON.stringify(grant.Condition)).toContain("aws:PrincipalArn");
    });
  });

  // T-PB6-4; Platform - Registry marker writer ("never before permissions exist")
  it("T-PB6-4: the custom resource depends on the marker role's policy", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const policyIds = Object.entries(t.findResources("AWS::IAM::Policy"))
      .filter(([, p]) =>
        JSON.stringify((p.Properties as Json).Roles ?? []).includes(roleId),
      )
      .map(([id]) => id);
    expect(policyIds.length).toBeGreaterThan(0);
    const [, res] = customResources(t)[0] as [string, Json];
    const deps = ([] as string[]).concat(res.DependsOn ?? []);
    for (const id of policyIds) expect(deps).toContain(id);
  });

  // B1; Platform - Encryption key: the key policy grants via aws:PrincipalArn
  // on the account root, so the role's own IAM policy must allow the key use.
  it("B1: the marker role's IAM policy holds exactly kms:Decrypt and kms:GenerateDataKey on the CMK", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const statements = policiesOf(t, roleId).flatMap(
      (d) => d.Statement as Json[],
    );
    const kms = statements.filter((st) =>
      actionsOf(st).some((a) => a.startsWith("kms:")),
    );
    expect(kms).toHaveLength(1);
    const st = kms[0] as Json;
    expect(st.Effect).toBe("Allow");
    expect(actionsOf(st).sort()).toEqual([
      "kms:Decrypt",
      "kms:GenerateDataKey",
    ]);
    const [keyId] = Object.keys(t.findResources("AWS::KMS::Key"));
    expect(JSON.stringify(st.Resource)).toContain(keyId);
    expect(JSON.stringify(st.Resource)).not.toContain('"*"');
  });

  // W2; CL6-D2 pattern: a PutItem with no LeadingKeys key condition is denied.
  it("W2: the PutItem statement requires dynamodb:LeadingKeys to be present (Null = false)", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const ddb = policiesOf(t, roleId)
      .flatMap((d) => d.Statement as Json[])
      .filter((st) => actionsOf(st).includes("dynamodb:PutItem"));
    expect(ddb).toHaveLength(1);
    expect((ddb[0] as Json).Condition?.Null?.["dynamodb:LeadingKeys"]).toBe(
      "false",
    );
  });

  // W3; Platform - Registry marker writer: the stack owns the provider's logs.
  it("W3: a stack-owned log group with retention is the provider function's LoggingConfig.LogGroup", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const groups = Object.entries(t.findResources("AWS::Logs::LogGroup"));
    expect(groups).toHaveLength(1);
    const [groupId, group] = groups[0] as [string, Json];
    expect(typeof group.Properties.RetentionInDays).toBe("number");
    const fns = Object.values(t.findResources("AWS::Lambda::Function")).filter(
      (f) => JSON.stringify((f.Properties as Json).Role).includes(roleId),
    );
    expect(fns).toHaveLength(1);
    expect(
      JSON.stringify((fns[0] as Json).Properties.LoggingConfig?.LogGroup),
    ).toContain(groupId);
  });

  // PB6 review pass 2 WARN; Platform - Data isolation, "Registry marker writer":
  // logs only to its stack-owned log group (CreateLogStream, PutLogEvents on that group).
  it("PB6-W: the marker role carries no AWSLambdaBasicExecutionRole managed policy", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const role = t.toJSON().Resources[roleId] as Json;
    expect(
      JSON.stringify(role.Properties.ManagedPolicyArns ?? []),
    ).not.toContain("AWSLambdaBasicExecutionRole");
  });

  it("PB6-W: exactly one logs statement: CreateLogStream + PutLogEvents on the RegistryMarkerLogGroup, never '*'", () => {
    const [roleId] = markerRole(t, env) as [string, Json];
    const logs = policiesOf(t, roleId)
      .flatMap((d) => d.Statement as Json[])
      .filter((st) => actionsOf(st).some((a) => a.startsWith("logs:")));
    expect(logs).toHaveLength(1);
    const st = logs[0] as Json;
    expect(st.Effect).toBe("Allow");
    expect(actionsOf(st).sort()).toEqual([
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]);
    expect(actionsOf(st)).not.toContain("logs:CreateLogGroup");
    const [groupId] = Object.keys(t.findResources("AWS::Logs::LogGroup"));
    const resource = JSON.stringify(st.Resource);
    expect(resource).not.toBe('"*"');
    expect(resource).not.toBe('["*"]');
    expect(resource).toContain(groupId as string);
    expect(resource).toContain("Fn::GetAtt");
  });
});
