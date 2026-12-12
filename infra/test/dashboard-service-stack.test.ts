// Source: docs/specs/2026-11-10-platform.md — "Runtime", "Task role policy",
// "Ownership", "Load balancer" (import vs create), "Alarms", "CI deploy role",
// "Not created"; docs/specs/2026-11-10-access-control.md — "API routes"
// (health path). Contract: temp/run/rp-contract.md. Rule 50 (no static keys,
// least privilege).
import { GSI1_NAME } from "@llm-usage-lens/shared";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { DashboardServiceStack } from "../lib/dashboard-service-stack";
import { parseAppInputs } from "../lib/inputs";

import {
  ACCOUNT,
  ALB_SG,
  CERT_ARN,
  CIDR,
  ENTRA_ID,
  ENTRA_ISSUER,
  HOST,
  LISTENER_ARN,
  REGION,
  TASK_WRITE_PREFIXES,
  TOPIC_ARN,
  actionsOf,
  contextFor,
  synthApp,
} from "./support";
import type { Mode } from "./support";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- CFN template JSON is untyped
type Stmt = {
  Effect?: string;
  Action?: unknown;
  Resource?: unknown;
  Condition?: Json;
};

const str = (v: unknown) => JSON.stringify(v);

function policyStatementsFor(t: Template, roleId: string): Stmt[] {
  const out: Stmt[] = [];
  for (const res of Object.values(t.findResources("AWS::IAM::Policy"))) {
    const props = res.Properties as Json;
    if (str(props.Roles).includes(`"${roleId}"`)) {
      out.push(...(props.PolicyDocument.Statement as Stmt[]));
    }
  }
  return out;
}

function roleIdFromTaskDef(
  t: Template,
  key: "TaskRoleArn" | "ExecutionRoleArn",
) {
  const [td] = Object.values(t.findResources("AWS::ECS::TaskDefinition"));
  const arn = (td?.Properties as Json)[key] as Json;
  return (arn["Fn::GetAtt"] as string[])[0] as string;
}

const sorted = (xs: string[]) => [...xs].sort();
const resourcesOf = (s: Stmt) =>
  Array.isArray(s.Resource) ? s.Resource : [s.Resource];

function ingressRulesFor(t: Template, sgId: string): Json[] {
  const rules: Json[] = [];
  const sg = t.toJSON().Resources[sgId] as Json;
  rules.push(
    ...((sg.Properties.SecurityGroupIngress as Json[] | undefined) ?? []),
  );
  for (const r of Object.values(
    t.findResources("AWS::EC2::SecurityGroupIngress"),
  )) {
    const p = r.Properties as Json;
    if (str(p.GroupId).includes(`"${sgId}"`)) rules.push(p);
  }
  return rules;
}

function serviceSgId(t: Template): string {
  const [svc] = Object.values(t.findResources("AWS::ECS::Service"));
  const sgs = (svc?.Properties as Json).NetworkConfiguration.AwsvpcConfiguration
    .SecurityGroups as Json[];
  return (sgs[0]?.["Fn::GetAtt"] as string[])[0] as string;
}

describe.each(["import", "create"] as Mode[])(
  "DashboardServiceStack (%s mode)",
  (mode) => {
    const t = synthApp(mode, "dev");

    describe("imports, never creates, shared infrastructure", () => {
      it("uses SSM parameter references for the FoundationStack resources", () => {
        const params = Object.keys(t.toJSON().Parameters ?? {});
        for (const n of [
          "tablename",
          "tablearn",
          "kmskeyarn",
          "clustername",
          "repositoryname",
        ]) {
          expect(params.some((p) => p.includes("infra" + n))).toBe(true);
        }
      });

      it("creates no data-plane or topic resources", () => {
        t.resourceCountIs("AWS::DynamoDB::Table", 0);
        t.resourceCountIs("AWS::KMS::Key", 0);
        t.resourceCountIs("AWS::ECS::Cluster", 0);
        t.resourceCountIs("AWS::ECR::Repository", 0);
        t.resourceCountIs("AWS::SNS::Topic", 0);
        t.resourceCountIs("AWS::SSM::Parameter", 0);
        t.resourceCountIs("AWS::SecretsManager::Secret", 0);
      });
    });

    describe("task definition and service", () => {
      it("runs one container on port 3000 from the ECR repo at the image tag", () => {
        t.hasResourceProperties("AWS::ECS::TaskDefinition", {
          RequiresCompatibilities: ["FARGATE"],
          NetworkMode: "awsvpc",
          ContainerDefinitions: [
            Match.objectLike({
              PortMappings: [Match.objectLike({ ContainerPort: 3000 })],
            }),
          ],
        });
        const [td] = Object.values(t.findResources("AWS::ECS::TaskDefinition"));
        const image = str(
          ((td?.Properties as Json).ContainerDefinitions as Json[])[0]?.Image,
        );
        expect(image).toContain("dkr.ecr");
        expect(image).toContain("latest");
      });

      it("sets the non-secret environment", () => {
        t.hasResourceProperties("AWS::ECS::TaskDefinition", {
          ContainerDefinitions: [
            Match.objectLike({
              Environment: Match.arrayWith([
                Match.objectLike({ Name: "DYNAMODB_TABLE_NAME" }),
                { Name: "AWS_REGION", Value: "ap-southeast-2" },
                { Name: "APP_ENV", Value: "dev" },
                { Name: "NODE_ENV", Value: "production" },
                { Name: "NEXT_PUBLIC_APP_URL", Value: `https://${HOST}` },
                { Name: "AUTH_URL", Value: `https://${HOST}` },
                { Name: "AUTH_MICROSOFT_ENTRA_ID_ID", Value: ENTRA_ID },
                { Name: "AUTH_MICROSOFT_ENTRA_ID_ISSUER", Value: ENTRA_ISSUER },
              ]),
            }),
          ],
        });
      });

      it("caps the Node heap at 512 MB in the web container while task memory stays 1024 (Platform spec — Runtime (heap cap, user 2026-12-13); implementation-phases PERF-0)", () => {
        const [td] = Object.values(t.findResources("AWS::ECS::TaskDefinition"));
        const props = td?.Properties as Json;
        const web = (props.ContainerDefinitions as Json[]).find(
          (c) => c.Name === "web",
        );
        expect(web).toBeDefined();
        expect(web?.Environment).toEqual(
          expect.arrayContaining([
            { Name: "NODE_OPTIONS", Value: "--max-old-space-size=512" },
          ]),
        );
        expect(String(props.Memory)).toBe("1024");
      });

      // Platform — Runtime and Access Control D38: no authenticator secret, so no TOTP key id.
      it("sets no TOTP_KMS_KEY_ID environment entry (Platform — Runtime; Access Control D38)", () => {
        const [td] = Object.values(t.findResources("AWS::ECS::TaskDefinition"));
        const c = (
          (td?.Properties as Json).ContainerDefinitions as Json[]
        )[0] as Json;
        const names = (c.Environment as Json[]).map((e) => e.Name);
        expect(names).not.toContain("TOTP_KMS_KEY_ID");
      });

      it("injects exactly the three secrets from SSM and no secret as plain environment", () => {
        const [td] = Object.values(t.findResources("AWS::ECS::TaskDefinition"));
        const c = (
          (td?.Properties as Json).ContainerDefinitions as Json[]
        )[0] as Json;
        const secrets = c.Secrets as Json[];
        expect(sorted(secrets.map((s) => s.Name as string))).toEqual([
          "AUTH_MICROSOFT_ENTRA_ID_SECRET",
          "AUTH_SECRET",
          "LITELLM_SERVICE_KEY",
        ]);
        const byName = Object.fromEntries(
          secrets.map((s) => [s.Name, str(s.ValueFrom)]),
        );
        expect(byName.AUTH_SECRET).toContain(
          "/llm-usage-lens/dev/app/auth-secret",
        );
        expect(byName.AUTH_MICROSOFT_ENTRA_ID_SECRET).toContain(
          "/llm-usage-lens/dev/app/entra-client-secret",
        );
        const envNames = (c.Environment as Json[]).map((e) => e.Name);
        expect(envNames).not.toContain("AUTH_SECRET");
        expect(envNames).not.toContain("AUTH_MICROSOFT_ENTRA_ID_SECRET");
        expect(str(c.Environment)).not.toMatch(
          /AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/,
        );
      });

      it("is a plain Fargate service with no public IP and a rollback circuit breaker", () => {
        t.resourceCountIs("AWS::ECS::Service", 1);
        t.hasResourceProperties("AWS::ECS::Service", {
          LaunchType: "FARGATE",
          DesiredCount: 1,
          NetworkConfiguration: {
            AwsvpcConfiguration: Match.objectLike({
              AssignPublicIp: "DISABLED",
            }),
          },
          DeploymentConfiguration: Match.objectLike({
            DeploymentCircuitBreaker: { Enable: true, Rollback: true },
          }),
        });
      });

      it("never drops below the desired count during a deploy", () => {
        t.hasResourceProperties("AWS::ECS::Service", {
          DeploymentConfiguration: Match.objectLike({
            MinimumHealthyPercent: 100,
          }),
        });
      });

      it("runs 2 tasks in prod", () => {
        synthApp(mode, "prod").hasResourceProperties("AWS::ECS::Service", {
          DesiredCount: 2,
        });
      });

      it("honours a custom image tag", () => {
        const stack = new DashboardServiceStack(new App(), "AppTag", {
          inputs: parseAppInputs({ ...contextFor(mode), imageTag: "abc123" }),
          env: { account: ACCOUNT, region: REGION },
        });
        expect(str(Template_fromStack(stack))).toContain("abc123");
      });
    });

    describe("log groups", () => {
      it("has an app log group with retention and an audit group with 400 days under the CMK", () => {
        t.hasResourceProperties("AWS::Logs::LogGroup", {
          LogGroupName: "/llm-usage-lens/dev/audit",
          RetentionInDays: 400,
          KmsKeyId: Match.anyValue(),
        });
        const groups = Object.values(t.findResources("AWS::Logs::LogGroup"));
        expect(groups.length).toBeGreaterThanOrEqual(2);
        for (const g of groups) {
          expect((g.Properties as Json).RetentionInDays).toBeTypeOf("number");
        }
        const audit = groups.find(
          (g) =>
            (g.Properties as Json).LogGroupName === "/llm-usage-lens/dev/audit",
        );
        expect(str((audit?.Properties as Json).KmsKeyId)).toContain(
          "kmskeyarn",
        );
      });
    });

    describe("task role (Task role policy)", () => {
      const stmts = policyStatementsFor(t, roleIdFromTaskDef(t, "TaskRoleArn"));

      // Platform spec — Task role policy, Budget-reset ledger row (PutItem only,
      // BRESET#*; added 2026-11-18, unit TRK1) and NOTIF#* BatchWriteItem
      // (createNotifications throws on a failed batch, Data Model - Notifications;
      // TRK1 review round 1, Q-B1).
      it("has exactly the read, scoped-write, audit-put, ledger-put, notif-batch-write, table-only scan, audit-log and CMK statements", () => {
        expect(stmts).toHaveLength(8);
        for (const s of stmts) expect(s.Effect).toBe("Allow");
      });

      it("reads: Get/BatchGet/Query/DescribeTable on the table and the GSI1 index only", () => {
        const read = stmts.find((s) =>
          actionsOf(s).includes("dynamodb:GetItem"),
        );
        expect(sorted(actionsOf(read ?? {}))).toEqual(
          sorted([
            "dynamodb:GetItem",
            "dynamodb:BatchGetItem",
            "dynamodb:Query",
            "dynamodb:DescribeTable",
          ]),
        );
        const res = resourcesOf(read ?? {});
        expect(res).toHaveLength(2);
        expect(
          res.some(
            (r) => str(r).includes("tablearn") && !str(r).includes("/index/"),
          ),
        ).toBe(true);
        expect(
          res.some(
            (r) =>
              str(r).includes("tablearn") &&
              str(r).includes(`/index/${GSI1_NAME}`),
          ),
        ).toBe(true);
        expect(read?.Condition).toBeUndefined();
      });

      // Platform spec - Task role policy, Reads row (decided 2026-11-18): Scan on
      // the TABLE only, never index/GSI1, for getAllAccounts until PERF-1b
      // (Data Model ~:158-172). A statement with the GSI1 resource cannot also
      // carry Scan, so it is its own statement (count 8, not 7).
      it("scan: dynamodb:Scan is granted by exactly one statement, on the table ARN only, never the index, no condition", () => {
        const scan = stmts.filter((s) =>
          actionsOf(s).includes("dynamodb:Scan"),
        );
        expect(scan).toHaveLength(1);
        const res = resourcesOf(scan[0] ?? {});
        expect(res).toHaveLength(1);
        expect(str(res[0])).toContain("tablearn");
        expect(str(res[0])).not.toContain("/index/");
        expect(scan[0]?.Effect).toBe("Allow");
        expect(scan[0]?.Condition).toBeUndefined();
        expect(actionsOf(scan[0] ?? {}).every((a) => !/\*/.test(a))).toBe(true);
      });

      // Platform spec — Ownership: ACCT# (account CRUD) and IDENT# (the identity
      // record and master-user lockout counter written on every sign-in, Phase
      // 4R.1; added 2026-11-11, security review H2). Nothing else until 4R.2/L2.
      it("writes: only on the table, restricted to the eighteen Platform write prefixes", () => {
        const write = stmts.find(
          (s) =>
            actionsOf(s).includes("dynamodb:PutItem") &&
            actionsOf(s).includes("dynamodb:UpdateItem"),
        );
        expect(sorted(actionsOf(write ?? {}))).toEqual(
          sorted([
            "dynamodb:PutItem",
            "dynamodb:UpdateItem",
            "dynamodb:DeleteItem",
            "dynamodb:ConditionCheckItem",
          ]),
        );
        const stringLike = write?.Condition?.["ForAllValues:StringLike"];
        expect(Object.keys(write?.Condition ?? {})).toEqual([
          "ForAllValues:StringLike",
        ]);
        expect(Object.keys(stringLike ?? {})).toEqual(["dynamodb:LeadingKeys"]);
        expect(sorted(stringLike?.["dynamodb:LeadingKeys"] ?? [])).toEqual(
          TASK_WRITE_PREFIXES,
        );
        const keys: string[] =
          write?.Condition?.["ForAllValues:StringLike"]?.[
            "dynamodb:LeadingKeys"
          ] ?? [];
        for (const other of ["AUDIT#*", "SYSTEM#*", "*"]) {
          expect(keys).not.toContain(other);
        }
        const res = resourcesOf(write ?? {});
        expect(res).toHaveLength(1);
        expect(str(res[0])).not.toContain("/index/");
      });

      it("grants kms:Decrypt and GenerateDataKey on the CMK", () => {
        const kms = stmts.find((s) =>
          actionsOf(s).some((a) => a.startsWith("kms:")),
        );
        expect(sorted(actionsOf(kms ?? {}))).toEqual(
          sorted(["kms:Decrypt", "kms:GenerateDataKey"]),
        );
        expect(str(kms?.Resource)).toContain("kmskeyarn");
      });

      it("grants nothing else: no wildcards, Scan outside its table-only statement, TransactWriteItems, ssm or secretsmanager", () => {
        const all = stmts.flatMap(actionsOf);
        // Scan only in the one table-only Scan statement (see "scan" above).
        expect(
          stmts.filter((s) => actionsOf(s).includes("dynamodb:Scan")),
        ).toHaveLength(1);
        expect(all).not.toContain("dynamodb:TransactWriteItems");
        for (const a of all) {
          expect(a).not.toMatch(/\*/);
          expect(a).not.toMatch(/^(ssm|secretsmanager|iam|s3|sts):/);
        }
        for (const s of stmts) {
          for (const r of resourcesOf(s)) expect(r).not.toBe("*");
        }
        expect(str(stmts)).not.toContain("SYSTEM");
        // AUDIT# appears only in the single PutItem-only audit statement.
        const withAudit = stmts.filter((s) => str(s).includes("AUDIT#"));
        expect(withAudit).toHaveLength(1);
        expect(actionsOf(withAudit[0] ?? {})).toEqual(["dynamodb:PutItem"]);
      });
    });

    describe("execution role", () => {
      const stmts = policyStatementsFor(
        t,
        roleIdFromTaskDef(t, "ExecutionRoleArn"),
      );

      it("reads only the three secret parameters", () => {
        const ssm = stmts.filter((s) =>
          actionsOf(s).some((a) => a.startsWith("ssm:")),
        );
        expect(ssm).toHaveLength(1);
        expect(actionsOf(ssm[0] ?? {})).toEqual(["ssm:GetParameters"]);
        const res = resourcesOf(ssm[0] ?? {});
        expect(res).toHaveLength(3);
        expect(str(res)).toContain("/llm-usage-lens/dev/litellm/service-key");
        expect(str(res)).toContain("/llm-usage-lens/dev/app/auth-secret");
        expect(str(res)).toContain(
          "/llm-usage-lens/dev/app/entra-client-secret",
        );
      });

      it("decrypts with the CMK and has no wildcard SSM or broad Resource *", () => {
        const kms = stmts.find((s) => actionsOf(s).includes("kms:Decrypt"));
        expect(str(kms?.Resource)).toContain("kmskeyarn");
        for (const s of stmts) {
          for (const a of actionsOf(s)) expect(a).not.toMatch(/^ssm:\*|^\*$/);
          if (resourcesOf(s).includes("*")) {
            expect(actionsOf(s)).toEqual(["ecr:GetAuthorizationToken"]);
          }
        }
      });

      // Platform spec — Task role policy / Verification (RP): the execution role
      // may use the CMK only through SSM (security review L1).
      it("conditions kms:Decrypt on kms:ViaService for SSM in the collector region", () => {
        const kms = stmts.filter((s) => actionsOf(s).includes("kms:Decrypt"));
        expect(kms).toHaveLength(1);
        expect(kms[0]?.Condition).toEqual({
          StringEquals: {
            "kms:ViaService": "ssm.ap-southeast-2.amazonaws.com",
          },
        });
      });

      it("can pull from ECR and write logs", () => {
        const all = stmts.flatMap(actionsOf);
        expect(all).toEqual(
          expect.arrayContaining([
            "ecr:GetAuthorizationToken",
            "ecr:BatchGetImage",
            "logs:CreateLogStream",
            "logs:PutLogEvents",
          ]),
        );
      });
    });

    describe("network", () => {
      it("task security group admits only 3000/tcp from the ALB security group", () => {
        const rules = ingressRulesFor(t, serviceSgId(t));
        expect(rules.length).toBeGreaterThanOrEqual(1);
        for (const r of rules) {
          expect(r.IpProtocol).toBe("tcp");
          expect(r.FromPort).toBe(3000);
          expect(r.ToPort).toBe(3000);
          expect(r.CidrIp).toBeUndefined();
          expect(r.CidrIpv6).toBeUndefined();
          expect(r.SourceSecurityGroupId).toBeDefined();
        }
        if (mode === "import") {
          expect(rules.every((r) => r.SourceSecurityGroupId === ALB_SG)).toBe(
            true,
          );
        }
      });

      it("has no world-open ingress anywhere (egress is deliberately unrestricted)", () => {
        const resources = t.toJSON().Resources as Record<string, Json>;
        const ingress: Json[] = [];
        for (const r of Object.values(resources)) {
          if (r.Type === "AWS::EC2::SecurityGroupIngress") {
            ingress.push(r.Properties as Json);
          }
          if (r.Type === "AWS::EC2::SecurityGroup") {
            ingress.push(
              ...((r.Properties.SecurityGroupIngress as Json[]) ?? []),
            );
          }
        }
        expect(ingress.length).toBeGreaterThan(0);
        for (const rule of ingress) {
          expect(rule.CidrIp).not.toBe("0.0.0.0/0");
          expect(rule.CidrIpv6).not.toBe("::/0");
        }
      });

      it("target group is ip/HTTP 3000 with the /api/health check", () => {
        t.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
          TargetType: "ip",
          Port: 3000,
          Protocol: "HTTP",
          HealthCheckPath: "/api/health",
        });
      });
    });

    describe("alarms", () => {
      const alarms = Object.values(
        t.findResources("AWS::CloudWatch::Alarm"),
      ).map((a) => a.Properties as Json);

      it("has the four platform alarms and every one notifies the existing topic", () => {
        expect(alarms.length).toBeGreaterThanOrEqual(4);
        for (const a of alarms) {
          expect(a.AlarmActions).toContain(TOPIC_ARN);
        }
      });

      it("alarms when running tasks fall below desired (Container Insights)", () => {
        const running = alarms.find(
          (a) =>
            a.Namespace === "ECS/ContainerInsights" &&
            a.MetricName === "RunningTaskCount",
        );
        expect(running).toBeDefined();
        expect(running?.ComparisonOperator).toBe("LessThanThreshold");
        expect(running?.Threshold).toBe(1);
      });

      it("alarms on prod desired count of 2", () => {
        const prod = Object.values(
          synthApp(mode, "prod").findResources("AWS::CloudWatch::Alarm"),
        ).map((a) => a.Properties as Json);
        const running = prod.find((a) => a.MetricName === "RunningTaskCount");
        expect(running?.Threshold).toBe(2);
      });

      it("has metric filters on the app log group (5xx) and the audit log group (security events), each alarmed", () => {
        const filters = Object.values(
          t.findResources("AWS::Logs::MetricFilter"),
        ).map((f) => f.Properties as Json);
        // 5xx on the app group, security events on the audit group, and the
        // audit-delivery-failure filter on the app group (T19/T20).
        expect(filters).toHaveLength(3);
        const logGroups = t.findResources("AWS::Logs::LogGroup");
        const auditId = Object.keys(logGroups).find(
          (id) =>
            (logGroups[id]?.Properties as Json).LogGroupName ===
            "/llm-usage-lens/dev/audit",
        );
        expect(auditId).toBeDefined();
        expect(filters.some((f) => f.LogGroupName?.Ref === auditId)).toBe(true);
        for (const f of filters) expect(typeof f.LogGroupName).toBe("object");
        for (const f of filters) {
          const mt = (f.MetricTransformations as Json[])[0] as Json;
          expect(
            alarms.some(
              (a) =>
                a.MetricName === mt.MetricName &&
                a.Namespace === mt.MetricNamespace,
            ),
          ).toBe(true);
        }
      });

      it("alarms on tasks that fail to start or keep restarting (PendingTaskCount)", () => {
        const pending = alarms.find(
          (a) =>
            a.Namespace === "ECS/ContainerInsights" &&
            a.MetricName === "PendingTaskCount",
        );
        expect(pending).toBeDefined();
        expect(pending?.AlarmActions).toContain(TOPIC_ARN);
      });
    });

    describe("CI deploy role (GitHub OIDC)", () => {
      const roles = Object.entries(t.findResources("AWS::IAM::Role")).filter(
        ([, r]) =>
          str((r.Properties as Json).AssumeRolePolicyDocument).includes(
            "AssumeRoleWithWebIdentity",
          ),
      );

      it("exists exactly once", () => {
        expect(roles).toHaveLength(1);
      });

      it("trusts the existing GitHub OIDC provider, scoped to the repo, audience sts", () => {
        const doc = (roles[0]?.[1].Properties as Json)
          .AssumeRolePolicyDocument as Json;
        const [s] = doc.Statement as Json[];
        expect(s?.Action).toBe("sts:AssumeRoleWithWebIdentity");
        expect(str(s?.Principal.Federated)).toContain(
          "oidc-provider/token.actions.githubusercontent.com",
        );
        expect(str(s?.Principal.Federated)).toContain(ACCOUNT);
        expect(
          s?.Condition.StringEquals["token.actions.githubusercontent.com:aud"],
        ).toBe("sts.amazonaws.com");
        const key = "token.actions.githubusercontent.com:sub";
        const sub =
          s?.Condition.StringEquals?.[key] ?? s?.Condition.StringLike?.[key];
        expect(sub).toBe("repo:example-org/llm-usage-lens:environment:dev");
        expect(String(sub)).not.toContain("*");
        t.resourceCountIs("AWS::IAM::OIDCProvider", 0);
      });

      it("can push images, update the service, deploy its stack and assume CDK roles", () => {
        const stmts = policyStatementsFor(t, roles[0]?.[0] ?? "");
        const all = stmts.flatMap(actionsOf);
        expect(all).toEqual(
          expect.arrayContaining([
            "ecr:GetAuthorizationToken",
            "ecr:PutImage",
            "ecs:UpdateService",
            "ecs:DescribeServices",
            "sts:AssumeRole",
          ]),
        );
        expect(all.some((a) => a.startsWith("cloudformation:"))).toBe(true);
      });

      it("scopes ECR push actions to the dashboard repository only", () => {
        const stmts = policyStatementsFor(t, roles[0]?.[0] ?? "");
        const ecr = stmts.filter((x) =>
          actionsOf(x).some(
            (a) => a.startsWith("ecr:") && a !== "ecr:GetAuthorizationToken",
          ),
        );
        expect(ecr.length).toBeGreaterThanOrEqual(1);
        for (const x of ecr) {
          expect(actionsOf(x)).not.toContain("ecr:GetAuthorizationToken");
          for (const r of resourcesOf(x)) {
            expect(r).not.toBe("*");
            expect(str(r)).not.toContain("repository/*");
            expect(str(r)).toContain("repositoryname");
          }
        }
      });

      it("can never read secrets or escalate", () => {
        const stmts = policyStatementsFor(t, roles[0]?.[0] ?? "");
        for (const a of stmts.flatMap(actionsOf)) {
          expect(a).not.toMatch(/^ssm:(Get|\*)/);
          expect(a).not.toMatch(/^secretsmanager:/);
          expect(a).not.toMatch(/^kms:(Decrypt|\*)/);
          expect(a).not.toMatch(/^iam:\*/);
          expect(a).not.toBe("*");
        }
        for (const s of stmts) {
          if (resourcesOf(s).includes("*")) {
            expect(actionsOf(s)).toEqual(["ecr:GetAuthorizationToken"]);
          }
        }
        expect(str(stmts)).not.toMatch(/\/llm-usage-lens\/[a-z]+\/app\//);
      });
    });
  },
);

describe("DashboardServiceStack import mode - shared ALB", () => {
  const t = synthApp("import");

  it("creates no load balancer, listener or listener certificate", () => {
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 0);
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 0);
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::ListenerCertificate", 0);
  });

  it("adds exactly one host-header rule on the existing listener", () => {
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::ListenerRule", 1);
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::ListenerRule", {
      ListenerArn: LISTENER_ARN,
      Priority: 100,
      Conditions: [
        Match.objectLike({
          Field: "host-header",
          HostHeaderConfig: { Values: [HOST] },
        }),
      ],
      Actions: [Match.objectLike({ Type: "forward" })],
    });
  });

  it("creates no ALB-namespace alarm", () => {
    for (const a of Object.values(t.findResources("AWS::CloudWatch::Alarm"))) {
      expect((a.Properties as Json).Namespace).not.toBe("AWS/ApplicationELB");
    }
  });

  it("admits the container port from the supplied ALB security group", () => {
    const rules = ingressRulesFor(t, serviceSgId(t));
    expect(
      rules.some(
        (r) => r.SourceSecurityGroupId === ALB_SG && r.FromPort === 3000,
      ),
    ).toBe(true);
  });
});

describe("DashboardServiceStack create mode - own internal ALB", () => {
  const t = synthApp("create");

  it("creates one internal load balancer in the imported subnets", () => {
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 1);
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::LoadBalancer", {
      Scheme: "internal",
      Subnets: ["subnet-00000000000000001", "subnet-00000000000000002"],
    });
  });

  it("has a single HTTPS 443 listener with the imported certificate and TLS 1.2+ policy", () => {
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 1);
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Protocol: "HTTPS",
      Port: 443,
      Certificates: [{ CertificateArn: CERT_ARN }],
      SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06",
      DefaultActions: Match.anyValue(),
    });
    t.resourceCountIs("AWS::ElasticLoadBalancingV2::ListenerRule", 0);
  });

  it("ALB security group admits 443 from the company CIDR only", () => {
    const lb = Object.values(
      t.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer"),
    )[0];
    const sgRef = (
      (lb?.Properties as Json).SecurityGroups as Json[]
    )[0] as Json;
    const sgId = (sgRef["Fn::GetAtt"] as string[])[0] as string;
    const rules = ingressRulesFor(t, sgId);
    expect(rules.length).toBeGreaterThanOrEqual(1);
    for (const r of rules) {
      expect(r.CidrIp).toBe(CIDR);
      expect(r.FromPort).toBe(443);
      expect(r.ToPort).toBe(443);
      expect(r.CidrIpv6).toBeUndefined();
    }
  });

  it("alarms on unhealthy hosts and target 5xx", () => {
    const alarms = Object.values(t.findResources("AWS::CloudWatch::Alarm")).map(
      (a) => a.Properties as Json,
    );
    for (const metric of ["UnHealthyHostCount", "HTTPCode_Target_5XX_Count"]) {
      const a = alarms.find(
        (x) => x.Namespace === "AWS/ApplicationELB" && x.MetricName === metric,
      );
      expect(a, metric).toBeDefined();
      expect(a?.AlarmActions).toContain(TOPIC_ARN);
    }
  });
});

// Unit BP, Platform spec - Base path (Q2, user 2026-11-17): the ECS platform
// does not serve under the prefix; its rule stays host-based. With the optional
// context key `basePath` set, infra only derives the health path and the app
// URLs: the target group checks <prefix>/api/health, NEXT_PUBLIC_APP_URL
// carries the prefix, AUTH_URL stays origin-only (BP-D9). With none, the synth
// is unchanged: every assertion above runs without the key. Test T12.
describe.each(["import", "create"] as Mode[])(
  "DashboardServiceStack with a base path (%s mode)",
  (mode) => {
    const synthPrefixed = (basePath: string) => {
      const app = new App();
      const stack = new DashboardServiceStack(app, "App", {
        inputs: parseAppInputs({ ...contextFor(mode, "dev"), basePath }),
        env: { account: ACCOUNT, region: REGION },
      });
      return Template.fromStack(stack);
    };
    const t = synthPrefixed("/llm-lens");

    it("health-checks <prefix>/api/health", () => {
      t.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
        HealthCheckPath: "/llm-lens/api/health",
      });
    });

    it("puts the prefix in NEXT_PUBLIC_APP_URL and keeps AUTH_URL origin-only", () => {
      t.hasResourceProperties("AWS::ECS::TaskDefinition", {
        ContainerDefinitions: [
          Match.objectLike({
            Environment: Match.arrayWith([
              {
                Name: "NEXT_PUBLIC_APP_URL",
                Value: `https://${HOST}/llm-lens`,
              },
              { Name: "AUTH_URL", Value: `https://${HOST}` },
            ]),
          }),
        ],
      });
    });

    it("keeps the listener rule host-based, with no path condition (Q2)", () => {
      if (mode !== "import") return;
      const rules = Object.values(
        t.findResources("AWS::ElasticLoadBalancingV2::ListenerRule"),
      );
      expect(rules).toHaveLength(1);
      for (const rule of rules) {
        const fields = ((rule.Properties as Json).Conditions as Json[]).map(
          (c) => c.Field,
        );
        expect(fields).toEqual(["host-header"]);
      }
    });

    it.each(["llm-lens", "/llm-lens/", "/Llm", "//x"])(
      "fails closed on the invalid basePath %j (BP-D2)",
      (basePath) => {
        expect(() => synthPrefixed(basePath)).toThrow();
      },
    );

    it("treats an empty basePath as none: the health path stays /api/health", () => {
      synthPrefixed("").hasResourceProperties(
        "AWS::ElasticLoadBalancingV2::TargetGroup",
        { HealthCheckPath: "/api/health" },
      );
    });
  },
);

function Template_fromStack(stack: DashboardServiceStack): unknown {
  return App.of(stack)?.synth().getStackArtifact(stack.artifactId).template;
}
