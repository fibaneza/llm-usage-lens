import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BEDROCK_PRICES_AP_SOUTHEAST_2 } from "@llm-usage-lens/shared";
import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../config";
import { createAwsClients } from "./aws-clients";
import { createSources } from "./create-sources";

// T-CL21 (the us-east-1 Cost Explorer endpoint), System Architecture -
// Region (Cost Explorer is the one exception to the Sydney-only collector),
// Rule 50.1 (default credential chain only) and Rule 60.19 (configuration
// read only in src/config.ts). Unit CL4 scope B: clients take the region from
// loadConfig.
const config = loadConfig({
  DYNAMODB_TABLE_NAME: "bedrock-usage",
  AWS_REGION: "ap-southeast-2",
  COST_EXPLORER_ROLE_ARN: "arn:aws:iam::123456789012:role/CostExplorerReadRole",
  EVENT_DATA_STORE_ID: "eds-0001",
});

describe("createAwsClients (T-CL21, Region)", () => {
  it("builds the Cost Explorer client on us-east-1 and every other client on the configured region", async () => {
    const clients = createAwsClients(config);
    expect(await clients.costExplorer.config.region()).toBe("us-east-1");
    expect(await clients.cloudWatch.config.region()).toBe(config.region);
    expect(await clients.cloudTrail.config.region()).toBe(config.region);
    expect(await clients.bedrock.config.region()).toBe(config.region);
  });
});

describe("createSources (Collector code layout; replaces the CL3 refusal)", () => {
  it("returns every port and the Sydney price table without calling AWS", () => {
    const sources = createSources(config);
    expect(typeof sources.costs.costs).toBe("function");
    expect(typeof sources.cloudWatch.usage).toBe("function");
    expect(typeof sources.cloudTrail.usage).toBe("function");
    expect(typeof sources.hourly.hourly).toBe("function");
    expect(sources.prices).toBe(BEDROCK_PRICES_AP_SOUTHEAST_2);
  });
});

describe("source files hold no credential and read no environment (Rule 50.1, 60.19)", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(dir).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
  );

  it("finds the adapter files", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  it.each(["accessKeyId", "secretAccessKey", "AWS_ACCESS_KEY", "process.env"])(
    "no src/sources file mentions %s",
    (needle) => {
      for (const file of files) {
        expect(readFileSync(join(dir, file), "utf8"), file).not.toContain(
          needle,
        );
      }
    },
  );
});

// System Architecture - Lambda Collector Flow (lines ~185-231, 316): "Assume
// CostExplorerReadRole in the management account and query Cost Explorer";
// Rule 50.1 (no static keys: the source credentials are the default chain).
// The seam is the injected `assumeRole` factory; no STS call is made here.
describe("createAwsClients - Cost Explorer assumes the management-account role (System Architecture, Flow)", () => {
  const staticCredentials = {
    accessKeyId: "ASIATESTONLY",
    secretAccessKey: "test-only",
    sessionToken: "test-only",
  };

  it("asks the factory for credentials of config.costExplorerRoleArn with a session name, in us-east-1, once", async () => {
    const assumeRole = vi.fn<
      (params: {
        roleArn: string;
        roleSessionName: string;
        region: string;
      }) => () => Promise<typeof staticCredentials>
    >(() => async () => staticCredentials);
    const clients = createAwsClients(config, { assumeRole });
    expect(assumeRole).toHaveBeenCalledTimes(1);
    const params = assumeRole.mock.calls[0]?.[0];
    expect(params?.roleArn).toBe(config.costExplorerRoleArn);
    expect(params?.roleSessionName).toMatch(/^[\w+=,.@-]{2,64}$/);
    expect(params?.region).toBe("us-east-1");
    const credentials = clients.costExplorer.config.credentials;
    expect(typeof credentials).toBe("function");
    expect(await (credentials as () => Promise<unknown>)()).toMatchObject(
      staticCredentials,
    );
  });
});
