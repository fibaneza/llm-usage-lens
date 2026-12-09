// Source: implementation-phases - Round 5, unit CL5 (T-CL30); System
// Architecture - "Infrastructure as Code" (Monorepo bundling: the
// workspace:* shared package cannot be resolved at Lambda runtime, so the
// bundle must inline it). Runs esbuild once; no AWS call.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CollectorStack } from "../lib/collector-stack";

import { ACCOUNT, REGION, TOPIC_ARN } from "./support";

const outdir = mkdtempSync(join(tmpdir(), "collector-bundle-"));
afterAll(() => rmSync(outdir, { recursive: true, force: true }));

function bundle(): string {
  const app = new App({
    outdir,
    context: { "aws:cdk:enable-asset-metadata": true },
  });
  const stack = new CollectorStack(app, "Collector", {
    appEnv: "dev",
    costExplorerRoleArn: "arn:aws:iam::111122223333:role/CostExplorerReadRole",
    eventDataStoreId: "eds-0000",
    alarmTopicArn: TOPIC_ARN,
    env: { account: ACCOUNT, region: REGION },
  });
  const template = Template.fromStack(stack);
  const [fn] = Object.values(template.findResources("AWS::Lambda::Function"));
  const assetPath = (fn?.Metadata as Record<string, string>)["aws:asset:path"];
  expect(assetPath).toBeDefined();
  const dir = join(outdir, assetPath as string);
  expect(readdirSync(dir)).toContain("index.js");
  return readFileSync(join(dir, "index.js"), "utf8");
}

describe("CollectorStack bundle (T-CL30)", () => {
  let code = "";
  beforeAll(() => {
    code = bundle();
  });

  it("inlines the shared package's code", () => {
    // SYNC_SK and the loadConfig error come from packages/shared and src/config.ts.
    expect(code).toContain("SYNC#LATEST");
    expect(code).toContain("Invalid collector environment");
  });

  it("leaves no runtime import of a workspace package", () => {
    expect(code).not.toMatch(/require\(["']@llm-usage-lens\//);
    expect(code).not.toMatch(/from\s*["']@llm-usage-lens\//);
  });

  // The SDK requires left are the optional SigV4a signers
  // (signature-v4-crt, signature-v4a), loaded in a try/catch only for SigV4a;
  // the collector signs with SigV4.
  it("bundles the AWS SDK it uses instead of relying on the runtime's copy", () => {
    const sdkRequires = new Set(
      code.match(/require\(["']@aws-sdk\/[^"']+["']\)/g) ?? [],
    );
    expect(
      [...sdkRequires].filter(
        (r) => !/@aws-sdk\/signature-v4(-crt|a)["']/.test(r),
      ),
    ).toEqual([]);
  });
});
