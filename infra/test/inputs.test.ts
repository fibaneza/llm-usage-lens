// Source: docs/specs/2026-11-10-platform.md — "Inputs" (fail closed on missing
// or invalid context; import vs create ALB mode); contract rp-contract.md.
import { describe, expect, it } from "vitest";

import { AppEnvSchema, parseAppInputs, ssmPrefix } from "../lib/inputs";

import {
  ALB_SG,
  CERT_ARN,
  CIDR,
  ENTRA_ID,
  ENTRA_ISSUER,
  HOST,
  LISTENER_ARN,
  TOPIC_ARN,
  contextFor,
  createContext,
  importContext,
} from "./support";

describe("AppEnvSchema / ssmPrefix", () => {
  it("accepts dev and prod only", () => {
    expect(AppEnvSchema.parse("dev")).toBe("dev");
    expect(AppEnvSchema.parse("prod")).toBe("prod");
    expect(AppEnvSchema.safeParse("staging").success).toBe(false);
  });

  it("builds the SSM prefix", () => {
    expect(ssmPrefix("dev")).toBe("/llm-usage-lens/dev");
    expect(ssmPrefix("prod")).toBe("/llm-usage-lens/prod");
  });
});

describe("parseAppInputs - import mode", () => {
  it("parses a valid context", () => {
    const inputs = parseAppInputs(importContext);
    expect(inputs).toMatchObject({
      env: "dev",
      account: "123456789012",
      vpcId: "vpc-00000000000000000",
      availabilityZones: ["ap-southeast-2a", "ap-southeast-2b"],
      privateSubnetIds: [
        "subnet-00000000000000001",
        "subnet-00000000000000002",
      ],
      certificateArn: CERT_ARN,
      dashboardHostname: HOST,
      alarmTopicArn: TOPIC_ARN,
      githubRepository: "example-org/llm-usage-lens",
      imageTag: "latest",
      loadBalancer: {
        mode: "import",
        listenerArn: LISTENER_ARN,
        listenerRulePriority: 100,
        albSecurityGroupId: ALB_SG,
      },
    });
  });

  it("accepts real arrays and a numeric priority", () => {
    const inputs = parseAppInputs({
      ...importContext,
      availabilityZones: ["ap-southeast-2a", "ap-southeast-2b"],
      privateSubnetIds: [
        "subnet-00000000000000001",
        "subnet-00000000000000002",
      ],
      listenerRulePriority: 7,
      imageTag: "abc123",
    });
    expect(inputs.imageTag).toBe("abc123");
    expect(inputs.loadBalancer).toMatchObject({ listenerRulePriority: 7 });
  });

  it("is import mode whenever listenerArn is present", () => {
    expect(parseAppInputs(importContext).loadBalancer.mode).toBe("import");
  });

  it.each(["albSecurityGroupId", "listenerRulePriority"])(
    "fails closed when %s is missing in import mode",
    (key) => {
      const ctx: Record<string, unknown> = { ...importContext };
      delete ctx[key];
      expect(() => parseAppInputs(ctx)).toThrow();
    },
  );

  it.each(["abc", "1.5", "0", "-3", ""])(
    "rejects non-numeric/invalid priority %j",
    (p) => {
      expect(() =>
        parseAppInputs({ ...importContext, listenerRulePriority: p }),
      ).toThrow();
    },
  );
});

describe("parseAppInputs - create mode", () => {
  it("parses a valid context", () => {
    const inputs = parseAppInputs(createContext);
    expect(inputs.loadBalancer).toEqual({
      mode: "create",
      companyCidrs: [CIDR],
    });
  });

  it("accepts a comma-separated CIDR list", () => {
    const inputs = parseAppInputs({
      ...createContext,
      companyCidrs: "10.0.0.0/8, 192.168.0.0/16",
    });
    expect(inputs.loadBalancer).toEqual({
      mode: "create",
      companyCidrs: ["10.0.0.0/8", "192.168.0.0/16"],
    });
  });

  it.each([
    ["missing", undefined],
    ["empty string", ""],
    ["empty array", []],
    ["open IPv4", "0.0.0.0/0"],
    ["open IPv4 among others", "10.0.0.0/8,0.0.0.0/0"],
    ["open IPv6", "::/0"],
    ["not a CIDR", "company"],
  ])("fails closed when companyCidrs is %s", (_n, value) => {
    const ctx: Record<string, unknown> = { ...createContext };
    if (value === undefined) delete ctx.companyCidrs;
    else ctx.companyCidrs = value;
    expect(() => parseAppInputs(ctx)).toThrow();
  });
});

describe("parseAppInputs - create mode CIDR validation", () => {
  it.each([
    "0.0.0.0/00",
    "999.1.1.1/24",
    "10.0.0.0/33",
    "10.0.0.0/-1",
    "10.0.0.0/08",
    "10.0.0.0/7",
    "0.0.0.0/1,128.0.0.0/1",
    "10.0.0.0/",
    "10.0.0/8",
  ])("rejects %j", (companyCidrs) => {
    expect(() => parseAppInputs({ ...createContext, companyCidrs })).toThrow();
  });

  it.each([["10.0.0.0/8"], ["192.168.1.0/24"], ["10.1.2.3/32"]])(
    "accepts %j",
    (companyCidrs) => {
      expect(
        parseAppInputs({ ...createContext, companyCidrs }).loadBalancer,
      ).toEqual({ mode: "create", companyCidrs: [companyCidrs] });
    },
  );
});

describe("parseAppInputs - fails closed", () => {
  it.each([
    "env",
    "account",
    "vpcId",
    "availabilityZones",
    "privateSubnetIds",
    "certificateArn",
    "dashboardHostname",
    "alarmTopicArn",
    "githubRepository",
    "entraClientId",
    "entraIssuer",
  ])("throws when %s is missing", (key) => {
    const ctx: Record<string, unknown> = { ...importContext };
    delete ctx[key];
    expect(() => parseAppInputs(ctx)).toThrow();
  });

  it("parses the Entra inputs", () => {
    expect(parseAppInputs(importContext)).toMatchObject({
      entraClientId: ENTRA_ID,
      entraIssuer: ENTRA_ISSUER,
    });
  });

  it.each(["http://login.microsoftonline.com/x/v2.0", "login.example", ""])(
    "rejects a non-https entraIssuer %j",
    (entraIssuer) => {
      expect(() => parseAppInputs({ ...importContext, entraIssuer })).toThrow();
    },
  );

  it("rejects an empty entraClientId", () => {
    expect(() =>
      parseAppInputs({ ...importContext, entraClientId: "" }),
    ).toThrow();
  });

  it("throws on an invalid env", () => {
    expect(() =>
      parseAppInputs({ ...importContext, env: "staging" }),
    ).toThrow();
  });

  it("throws on a non-12-digit account", () => {
    expect(() =>
      parseAppInputs({ ...importContext, account: "1234" }),
    ).toThrow();
  });

  it("throws when subnets and AZs differ in length", () => {
    expect(() =>
      parseAppInputs({
        ...importContext,
        availabilityZones: "ap-southeast-2a",
      }),
    ).toThrow();
  });

  it("throws with fewer than 2 subnets", () => {
    expect(() =>
      parseAppInputs({
        ...importContext,
        availabilityZones: "ap-southeast-2a",
        privateSubnetIds: "subnet-00000000000000001",
      }),
    ).toThrow();
  });

  it("throws on an empty context", () => {
    expect(() => parseAppInputs({})).toThrow();
  });
});

// Source: docs/specs/2026-11-10-platform.md - Inputs, litellmUserSyncSchedule
// (unit SYNC2): optional, absent or "off" means no schedule, no default.
describe("parseAppInputs litellmUserSyncSchedule", () => {
  it("has no default: absent leaves it unset", () => {
    expect(
      parseAppInputs(importContext).litellmUserSyncSchedule,
    ).toBeUndefined();
  });

  it("keeps a cron expression as given", () => {
    expect(
      parseAppInputs({
        ...importContext,
        litellmUserSyncSchedule: "cron(0 18 * * ? *)",
      }).litellmUserSyncSchedule,
    ).toBe("cron(0 18 * * ? *)");
  });

  it('"off" is accepted and means no schedule', () => {
    const v = parseAppInputs({
      ...importContext,
      litellmUserSyncSchedule: "off",
    }).litellmUserSyncSchedule;
    expect(v === undefined || v === "off").toBe(true);
  });

  it("rejects a value that is not a scheduler expression (fail-closed context parsing)", () => {
    expect(() =>
      parseAppInputs({
        ...importContext,
        litellmUserSyncSchedule: "every day at six",
      }),
    ).toThrow();
  });
});

// Platform spec - "Inputs" (unit CL5; amended unit SC1, SC-D6 to SC-D8): each
// collector input is optional on its own; none set and no collectorEnabled
// builds no CollectorStack. Placeholder ids (Rule 50.9).
describe("parseAppInputs collector inputs", () => {
  const CE = "arn:aws:iam::111122223333:role/CostExplorerReadRole";
  const EDS = "00000000-0000-0000-0000-000000000000";

  it("leaves the collector unset when both are absent or empty", () => {
    expect(parseAppInputs(contextFor("import")).collector).toBeUndefined();
    expect(
      parseAppInputs({
        ...contextFor("import"),
        costExplorerRoleArn: "",
        eventDataStoreId: "",
      }).collector,
    ).toBeUndefined();
  });

  // CR-D7 (implementation-phases - CR1): integer 30 to 3650; context values
  // arrive as strings.
  it("T-CR1-8 CR-D7: rollupRetentionDays parses to a number and lands in collector", () => {
    expect(
      parseAppInputs({ ...contextFor("import"), rollupRetentionDays: "90" })
        .collector,
    ).toEqual({ rollupRetentionDays: 90 });
  });

  it.each([
    ["below the minimum", "29"],
    ["above the maximum", "3651"],
    ["a non-integer", "90.5"],
    ["not a number", "ninety"],
  ])("T-CR1-8 CR-D7: rollupRetentionDays rejects %s", (_name, value) => {
    expect(() =>
      parseAppInputs({ ...contextFor("import"), rollupRetentionDays: value }),
    ).toThrow();
  });

  it("parses the pair", () => {
    expect(
      parseAppInputs({
        ...contextFor("import"),
        costExplorerRoleArn: CE,
        eventDataStoreId: EDS,
      }).collector,
    ).toEqual({ costExplorerRoleArn: CE, eventDataStoreId: EDS });
  });

  it.each([
    [
      "the role alone",
      { costExplorerRoleArn: CE },
      { costExplorerRoleArn: CE },
    ],
    ["the store alone", { eventDataStoreId: EDS }, { eventDataStoreId: EDS }],
    ["collectorEnabled=true alone", { collectorEnabled: "true" }, {}],
    [
      "collectorEnabled=true with empty keys",
      {
        collectorEnabled: "true",
        costExplorerRoleArn: "",
        eventDataStoreId: "",
      },
      {},
    ],
  ])("SC-D6 to SC-D8: builds the collector from %s", (_name, extra, want) => {
    expect(
      parseAppInputs({ ...contextFor("import"), ...extra }).collector,
    ).toEqual(want);
  });

  it("SC-D8: collectorEnabled=false alone builds no collector", () => {
    expect(
      parseAppInputs({ ...contextFor("import"), collectorEnabled: "false" })
        .collector,
    ).toBeUndefined();
  });

  it.each([
    [
      "collectorEnabled=false with a collector key (SC-D8)",
      { collectorEnabled: "false", eventDataStoreId: EDS },
    ],
    [
      "a collectorEnabled that is not true or false",
      { collectorEnabled: "yes" },
    ],
    [
      "a role ARN that is not an IAM role",
      {
        costExplorerRoleArn: "arn:aws:iam::111122223333:user/x",
        eventDataStoreId: EDS,
      },
    ],
    [
      "an event data store id that could break the Lake query",
      { costExplorerRoleArn: CE, eventDataStoreId: "x' OR 1=1" },
    ],
  ])("rejects %s", (_name, extra) => {
    expect(() =>
      parseAppInputs({ ...contextFor("import"), ...extra }),
    ).toThrow();
  });
});
