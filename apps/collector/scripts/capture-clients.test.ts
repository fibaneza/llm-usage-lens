import { beforeEach, describe, expect, it, vi } from "vitest";

// System Architecture - Captured data, T-CL2 (explicit profile and region);
// Rule 50.7 (the Cost Explorer API is served only from us-east-1). The
// client classes are recorded; no client is ever used to send.
const configs = vi.hoisted(() => ({
  made: [] as { client: string; config: Record<string, unknown> }[],
}));

function recorder(module: string, klass: string) {
  return async () => {
    const actual = await vi.importActual<Record<string, unknown>>(module);
    return {
      ...actual,
      [klass]: class {
        config: Record<string, unknown>;
        constructor(config: Record<string, unknown>) {
          this.config = config;
          configs.made.push({ client: klass, config });
        }
        send = vi.fn();
      },
    };
  };
}

vi.mock(
  "@aws-sdk/client-cost-explorer",
  recorder("@aws-sdk/client-cost-explorer", "CostExplorerClient"),
);
vi.mock(
  "@aws-sdk/client-cloudwatch",
  recorder("@aws-sdk/client-cloudwatch", "CloudWatchClient"),
);
vi.mock(
  "@aws-sdk/client-cloudtrail",
  recorder("@aws-sdk/client-cloudtrail", "CloudTrailClient"),
);
vi.mock(
  "@aws-sdk/client-cloudwatch-logs",
  recorder("@aws-sdk/client-cloudwatch-logs", "CloudWatchLogsClient"),
);
vi.mock(
  "@aws-sdk/client-bedrock",
  recorder("@aws-sdk/client-bedrock", "BedrockClient"),
);
vi.mock("@aws-sdk/client-sts", recorder("@aws-sdk/client-sts", "STSClient"));

import { createClients } from "./capture";

describe("createClients (System Architecture - Captured data, T-CL2; Rule 50.7)", () => {
  beforeEach(() => {
    configs.made.length = 0;
  });

  it("builds the six clients with the explicit profile and region, Cost Explorer always in us-east-1", () => {
    const clients = createClients({ profile: "sim", region: "ap-southeast-2" });
    expect(Object.keys(clients).sort()).toEqual([
      "bedrock",
      "cloudTrail",
      "cloudWatch",
      "costExplorer",
      "logs",
      "sts",
    ]);
    const by = Object.fromEntries(
      configs.made.map((m) => [m.client, m.config]),
    );
    expect(by["CostExplorerClient"]?.["region"]).toBe("us-east-1");
    for (const k of [
      "CloudWatchClient",
      "CloudTrailClient",
      "CloudWatchLogsClient",
      "BedrockClient",
      "STSClient",
    ]) {
      expect(by[k]?.["region"], k).toBe("ap-southeast-2");
    }
    for (const m of configs.made) {
      expect(m.config["profile"], m.client).toBe("sim");
    }
  });
});
