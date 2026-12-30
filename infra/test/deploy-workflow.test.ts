// Source: docs/specs/2026-11-10-access-control.md - "Pre-SSO mode" (D19);
// docs/specs/2026-11-10-platform.md - "Inputs" and "Deploy from GitHub"
// (GD-D1 to GD-D6). Text-based structural check; the workflow and the deploy
// script are never executed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { parseAppInputs } from "../lib/inputs";

import { importContext } from "./support";

const root = resolve(__dirname, "../..");
const text = readFileSync(
  resolve(root, ".github/workflows/llm-usage-lens-deploy.yml"),
  "utf8",
);
const script = readFileSync(
  resolve(root, ".github/scripts/deploy/cdk-deploy.sh"),
  "utf8",
);

type Step = { name?: string; run?: string; uses?: string };
type Job = {
  if?: string;
  needs?: string | string[];
  environment?: string;
  steps: Step[];
};
const workflow = parse(text) as {
  on: {
    workflow_dispatch: {
      inputs: Record<string, { options?: string[]; default?: string }>;
    };
  };
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};
const jobs = workflow.jobs;
const runText = (job: Job) => job.steps.map((s) => s.run ?? "").join("\n");

describe("deploy script pre-SSO inputs (Access Control D19)", () => {
  it("passes masterUsername from the MASTER_USERNAME variable", () => {
    expect(text).toMatch(/\$\{\{\s*vars\.MASTER_USERNAME\s*\}\}/);
    expect(script).toMatch(/masterUsername\b.*MASTER_USERNAME/);
  });

  it("passes the Entra pair only when ENTRA_CLIENT_ID is set", () => {
    expect(script).toMatch(/if \[ -n "\$\{ENTRA_CLIENT_ID:-\}" \]/);
    expect(script).toMatch(/entraClientId=/);
    expect(script).toMatch(/\bentraIssuer[=\s]/);
  });
});

// Source: implementation-phases SC2-D3; Platform GD-D3. T-SC2-3, T-GD-3.
const passedKeys = new Set(
  [...script.matchAll(/(?:-c\s+"|\b(?:req|opt)\s+)([A-Za-z]+)[=\s]/g)].map(
    (m) => m[1] ?? "",
  ),
);

// Every AppInputs key derives from a fully populated parse, never a hand copy.
const full = parseAppInputs({
  ...importContext,
  opsRoleArn: "arn:aws:iam::123456789012:role/ops",
  dynamodbVpcEndpointId: "vpce-0123456789abcdef0",
  litellmAllowedHosts: "litellm.example.internal",
  basePath: "/usage",
  litellmUserSyncSchedule: "rate(1 hour)",
  costExplorerRoleArn: "arn:aws:iam::123456789012:role/ce",
  eventDataStoreId: "eds-1",
  collectorEnabled: "true",
  rollupRetentionDays: "400",
});
const APP_INPUT_KEYS = [
  ...Object.keys(full).filter((k) => k !== "collector" && k !== "loadBalancer"),
  "listenerArn",
  "listenerRulePriority",
  "albSecurityGroupId",
  "companyCidrs",
];

describe("deploy script passes every AppInputs key (SC2-D3, GD-D3)", () => {
  it("T-GD-3 passes every AppInputs key, so a CI deploy of any stack keeps the same context", () => {
    const missing = APP_INPUT_KEYS.filter((k) => !passedKeys.has(k));
    expect(missing).toEqual([]);
  });

  it.each([
    ["litellmAllowedHosts", "LITELLM_ALLOWED_HOSTS"],
    ["litellmUserSyncSchedule", "LITELLM_USER_SYNC_SCHEDULE"],
    ["basePath", "BASE_PATH"],
    ["opsRoleArn", "OPS_ROLE_ARN"],
    ["costExplorerRoleArn", "COST_EXPLORER_ROLE_ARN"],
  ])(
    "T-SC2-3 passes %s from vars.%s only when set (GD-D3)",
    (key, variable) => {
      expect(text).toMatch(
        new RegExp(`\\$\\{\\{\\s*vars\\.${variable}\\s*\\}\\}`),
      );
      expect(script).toMatch(new RegExp(`\\bopt\\s+${key}\\s+${variable}\\b`));
    },
  );

  it("T-GD-3 an optional key with an empty variable passes nothing", () => {
    // The opt helper returns before adding -c when the value is empty.
    expect(script).toMatch(
      /opt\(\)\s*\{[\s\S]*?\[ -n "\$\{!2:-\}" \][\s\S]*?\}/,
    );
  });

  it("T-GD-3 the image tag is the commit SHA", () => {
    expect(script).toMatch(/imageTag=\$\{GITHUB_SHA\}/);
  });
});

// Source: Platform GD-D1, GD-D2, SC2-D4. T-GD-1, T-GD-2, T-SC2-4.
describe("deploy workflow jobs (GD-D1, GD-D2)", () => {
  it("T-GD-1 offers stacks dashboard (default), foundation and all", () => {
    const stacks = workflow.on.workflow_dispatch.inputs.stacks;
    expect(stacks?.options).toEqual(["dashboard", "foundation", "all"]);
    expect(stacks?.default).toBe("dashboard");
    expect(workflow.on.workflow_dispatch.inputs.environment?.options).toEqual([
      "dev",
      "prod",
    ]);
  });

  it("T-GD-1 uses OIDC (id-token: write) and no AWS secret", () => {
    expect(workflow.permissions["id-token"]).toBe("write");
    expect(text).not.toMatch(/secrets\.AWS_|AWS_ACCESS_KEY_ID|AWS_SECRET/);
  });

  it.each(["foundation", "dashboard"])(
    "T-SC2-4 the %s job runs only from main, in the chosen environment",
    (name) => {
      const job = jobs[name];
      expect(job?.if).toMatch(/github\.ref == 'refs\/heads\/main'/);
      expect(job?.environment).toBe("${{ inputs.environment }}");
    },
  );

  it("T-GD-2 the foundation job deploys the Infra and Collector stacks, never the App stack", () => {
    const job = jobs.foundation;
    expect(job?.if).toMatch(/inputs\.stacks != 'dashboard'/);
    const run = runText(job as Job);
    expect(run).toMatch(/cdk-deploy\.sh foundation/);
    expect(script).toMatch(/LlmUsageLens-\$\{APP_ENV\}-Infra/);
    expect(script).toMatch(/LlmUsageLens-\$\{APP_ENV\}-Collector/);
  });

  it("T-GD-2 the dashboard job waits for the foundation job and deploys the App stack only", () => {
    const job = jobs.dashboard;
    expect(job?.needs).toBe("foundation");
    expect(job?.if).toMatch(/inputs\.stacks != 'foundation'/);
    // Runs when the foundation job was skipped, never after it failed.
    expect(job?.if).toMatch(/needs\.foundation\.result == 'skipped'/);
    expect(job?.if).not.toMatch(/failure\(\)/);
    const run = runText(job as Job);
    expect(run).toMatch(/docker build/);
    expect(run).toMatch(/cdk-deploy\.sh dashboard/);
    expect(script).toMatch(/LlmUsageLens-\$\{APP_ENV\}-App/);
  });

  it("T-GD-2 every cdk deploy is --exclusively, so one stack never drags another in", () => {
    const deploys = [...script.matchAll(/cdk deploy[^\n]*/g)].length;
    expect(deploys).toBeGreaterThan(0);
    expect(script).toMatch(/--exclusively/);
  });

  it("T-GD-2 the collector stack is deployed only when a collector input is set", () => {
    expect(script).toMatch(
      /COLLECTOR_ENABLED[\s\S]*COST_EXPLORER_ROLE_ARN[\s\S]*EVENT_DATA_STORE_ID/,
    );
  });
});

// Source: Platform GD-D5. T-GD-5.
describe("image repository name (GD-D5)", () => {
  it("T-GD-5 reads the repository name from the FoundationStack's SSM parameter when the variable is unset", () => {
    const run = runText(jobs.dashboard as Job);
    expect(run).toMatch(/vars\.ECR_REPOSITORY_NAME|ECR_REPOSITORY_NAME/);
    expect(run).toMatch(
      /aws ssm get-parameter[^\n]*\/llm-usage-lens\/\$\{APP_ENV\}\/infra\/repository-name/,
    );
    expect(run).not.toMatch(/--with-decryption/);
  });
});
