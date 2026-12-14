// Source: System Architecture - "Cost Explorer Role (Management Account)",
// "Infrastructure as Code" (the committed `cost-explorer-read-role` template,
// unit SC1, 2026-12-14); Platform spec - "IaC layout" (self-contained repo,
// SC-D1). Placeholder ids only (Rule 50.9).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { collectorRoleName } from "../lib/collector-stack";

import { actionsOf } from "./support";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- CFN template JSON is untyped

const TEMPLATE_PATH = fileURLToPath(
  new URL("../management/cost-explorer-read-role.yaml", import.meta.url),
);
const raw = readFileSync(TEMPLATE_PATH, "utf8");
const template = parse(raw) as Json;
const resources = Object.values(template.Resources as Json);
const role = resources.find((r) => r.Type === "AWS::IAM::Role") as Json;

describe("cost-explorer-read-role template (System Architecture - Cost Explorer Role)", () => {
  it("holds exactly one resource, the IAM role CostExplorerReadRole", () => {
    expect(resources).toHaveLength(1);
    expect(role.Properties.RoleName).toBe("CostExplorerReadRole");
  });

  it("allows only the Cost Explorer reads the collector makes, nothing else", () => {
    const statements = (role.Properties.Policies as Json[]).flatMap(
      (p) => p.PolicyDocument.Statement as Json[],
    );
    expect(statements.every((s) => s.Effect === "Allow")).toBe(true);
    expect(statements.flatMap(actionsOf).sort()).toEqual([
      "ce:GetCostAndUsage",
      "ce:GetDimensionValues",
    ]);
    expect(role.Properties.ManagedPolicyArns).toBeUndefined();
  });

  it("trusts only the collector role of the chosen environment (aws:PrincipalArn)", () => {
    const trust = role.Properties.AssumeRolePolicyDocument.Statement as Json[];
    expect(trust).toHaveLength(1);
    const [st] = trust as [Json];
    expect(st.Effect).toBe("Allow");
    expect(actionsOf(st)).toEqual(["sts:AssumeRole"]);
    expect(st.Principal.AWS["Fn::Sub"]).toBe(
      "arn:${AWS::Partition}:iam::${ObservabilityAccountId}:root",
    );
    expect(st.Condition.ArnEquals["aws:PrincipalArn"]["Fn::Sub"]).toBe(
      "arn:${AWS::Partition}:iam::${ObservabilityAccountId}:role/llm-usage-lens-${AppEnv}-collector",
    );
  });

  it("names the same collector role as the CollectorStack for each environment", () => {
    const [st] = role.Properties.AssumeRolePolicyDocument.Statement as [Json];
    const principal = st.Condition.ArnEquals["aws:PrincipalArn"][
      "Fn::Sub"
    ] as string;
    const roleNamePattern = principal.slice(principal.indexOf(":role/") + 6);
    for (const env of ["dev", "prod"] as const) {
      expect(roleNamePattern.replace("${AppEnv}", env)).toBe(
        collectorRoleName(env),
      );
    }
    expect([...template.Parameters.AppEnv.AllowedValues].sort()).toEqual([
      "dev",
      "prod",
    ]);
    expect(template.Parameters.AppEnv.Default).toBeUndefined();
  });

  it("validates the observability account id as twelve digits", () => {
    expect(template.Parameters.ObservabilityAccountId.AllowedPattern).toBe(
      "^[0-9]{12}$",
    );
  });

  it("carries no account id, so it is safe to commit (Rule 50.9)", () => {
    expect(raw).not.toMatch(/\b\d{12}\b/);
  });

  it("uses long-form intrinsics only, so any YAML parser reads it", () => {
    expect(raw).not.toMatch(/!(Sub|Ref|GetAtt|Join)\b/);
  });

  it("outputs the role ARN, the CollectorStack's costExplorerRoleArn input", () => {
    expect(template.Outputs.RoleArn.Value["Fn::GetAtt"]).toEqual([
      "CostExplorerReadRole",
      "Arn",
    ]);
  });
});
