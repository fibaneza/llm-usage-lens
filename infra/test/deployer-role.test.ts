// Source: docs/specs/2026-11-10-platform.md - "Deploy from GitHub" (GD-D4).
// The deployer role is created out of band by a script; these checks read its
// policy file and wrapper. Nothing here calls AWS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const policyText = readFileSync(
  resolve(root, ".github/scripts/aws/iam/llm-usage-lens-deployer.json"),
  "utf8",
);
const wrapper = readFileSync(
  resolve(root, ".github/scripts/aws/create-llm-usage-lens-deployer-role.sh"),
  "utf8",
);

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: string | string[];
};
const policy = JSON.parse(policyText) as { Statement: Statement[] };
const asList = (v: string | string[]) => (Array.isArray(v) ? v : [v]);
const actions = policy.Statement.flatMap((s) => asList(s.Action));

describe("deployer role permissions (GD-D4, Rule 50)", () => {
  it("T-GD-4 holds no real account id, only tokens", () => {
    expect(policyText).not.toMatch(/\d{12}/);
    expect(policyText).toMatch(/__ACCOUNT_ID__/);
  });

  it("T-GD-4 allows only Allow statements and no wildcard action", () => {
    for (const s of policy.Statement) expect(s.Effect).toBe("Allow");
    for (const a of actions) expect(a).not.toMatch(/^\*$|:\*$/);
  });

  it("T-GD-4 can assume exactly the four CDK bootstrap roles", () => {
    const assume = policy.Statement.filter((s) =>
      asList(s.Action).includes("sts:AssumeRole"),
    );
    expect(assume).toHaveLength(1);
    const roles = asList(assume[0]?.Resource ?? []);
    expect(
      roles.map((r) => /cdk-hnb659fds-([a-z-]+)-role-/.exec(r)?.[1]).sort(),
    ).toEqual(["deploy", "file-publishing", "image-publishing", "lookup"]);
  });

  it("T-GD-4 pushes images only to this environment's FoundationStack repository", () => {
    const push = policy.Statement.find((s) =>
      asList(s.Action).includes("ecr:PutImage"),
    );
    expect(asList(push?.Resource ?? [])).toEqual([
      "arn:__PARTITION__:ecr:__REGION__:__ACCOUNT_ID__:repository/llmusagelens-__ENV__-infra-*",
    ]);
  });

  it("T-GD-4 reads only the non-secret repository-name parameter", () => {
    const ssm = policy.Statement.filter((s) =>
      asList(s.Action).some((a) => a.startsWith("ssm:")),
    );
    expect(ssm.flatMap((s) => asList(s.Action))).toEqual(["ssm:GetParameter"]);
    expect(ssm.flatMap((s) => asList(s.Resource))).toEqual([
      "arn:__PARTITION__:ssm:__REGION__:__ACCOUNT_ID__:parameter/llm-usage-lens/__ENV__/infra/repository-name",
    ]);
  });

  it.each(["iam:", "kms:", "dynamodb:", "secretsmanager:", "cloudformation:"])(
    "T-GD-4 grants no %s action directly (CloudFormation runs as the bootstrap roles)",
    (prefix) => {
      expect(actions.filter((a) => a.startsWith(prefix))).toEqual([]);
    },
  );
});

describe("deployer role trust (GD-D4)", () => {
  it("T-GD-4 is one role per environment, named llm-usage-lens-<env>-deployer", () => {
    expect(wrapper).toMatch(
      /ROLE_NAME="llm-usage-lens-\$\{APP_ENV\}-deployer"/,
    );
    expect(wrapper).toMatch(/dev\|prod/);
  });

  it("T-GD-4 pins the trust to the GitHub environment and the deploy workflow on main", () => {
    expect(wrapper).toMatch(/--env "\$\{APP_ENV\}"/);
    expect(wrapper).toMatch(
      /--workflow "[^"]*\/\.github\/workflows\/llm-usage-lens-deploy\.yml@refs\/heads\/main"/,
    );
  });

  it("T-GD-4 runs in ap-southeast-2 (Rule 50.7) and fills the environment token", () => {
    expect(wrapper).toMatch(/--region ap-southeast-2/);
    expect(wrapper).toMatch(/__ENV__/);
  });
});
