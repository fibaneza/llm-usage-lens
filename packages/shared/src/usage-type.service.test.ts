import { describe, expect, it } from "vitest";

import * as shared from "./index";
import {
  BEDROCK_COST_SERVICE,
  BEDROCK_EDITION_SUFFIX,
  classifyUsageType,
  isBedrockCostService,
} from "./usage-type";

// Source: docs/specs/2026-05-15-system-architecture.md - Ground-truth checks,
// Answers G5 (the Cost Explorer SERVICE filter) and G6 (the USAGE_TYPE strings
// and the optional `service` argument); unit CL4 scope A.
const INPUT = "APS2-MP:APS2_InputTokenCount-Units";
const OUTPUT = "APS2-MP:APS2_OutputTokenCount-Units";
const edition = (name: string) => `${name}${BEDROCK_EDITION_SUFFIX}`;

describe("classifyUsageType service argument (G6, Marketplace token usage)", () => {
  it.each([
    ["Claude Sonnet 4.6", "claude-sonnet"],
    ["Claude Haiku 4.5", "claude-haiku"],
    ["Claude Opus 4.6", "claude-opus"],
    ["Claude Mystery 9", "other"],
  ])("G6: %s input and output tokens classify as %s", (name, key) => {
    for (const usageType of [INPUT, OUTPUT]) {
      expect(classifyUsageType(usageType, edition(name))).toEqual({
        kind: "model",
        key,
      });
    }
  });

  it("G6: without a service the usage type names no Claude model", () => {
    for (const usageType of [INPUT, OUTPUT]) {
      const result = classifyUsageType(usageType);
      expect(result.kind === "model" ? result.key : "none").not.toMatch(
        /^claude-/,
      );
    }
  });

  it("G6: the service never overrides a non-model row (guardrails stay guardrails)", () => {
    expect(
      classifyUsageType(
        "APS2-Guardrail-TopicPolicyUnitsConsumed",
        edition("Claude Sonnet 4.6"),
      ),
    ).toEqual({ kind: "nonModel", category: "guardrails" });
  });

  it("G6: a usage type that names a model keeps it whatever the service says", () => {
    expect(
      classifyUsageType("APS2-NovaMicro-input-tokens", "Amazon Bedrock"),
    ).toEqual({ kind: "model", key: "other" });
  });

  it("is exported from the package entry point (Rule 20.5)", () => {
    expect(shared.isBedrockCostService).toBe(isBedrockCostService);
    expect(shared.BEDROCK_COST_SERVICE).toBe(BEDROCK_COST_SERVICE);
  });
});

describe("isBedrockCostService (G5, the Cost Explorer SERVICE filter)", () => {
  it("G5: the Bedrock service name is `Amazon Bedrock`", () => {
    expect(BEDROCK_COST_SERVICE).toBe("Amazon Bedrock");
    expect(BEDROCK_EDITION_SUFFIX).toBe(" (Amazon Bedrock Edition)");
  });

  it.each([
    "Amazon Bedrock",
    "Claude Sonnet 4.6 (Amazon Bedrock Edition)",
    "Claude Haiku 4.5 (Amazon Bedrock Edition)",
  ])("G5: %s carries Bedrock usage", (service) => {
    expect(isBedrockCostService(service)).toBe(true);
  });

  it.each([
    ["another AWS service", "AWS Lambda"],
    ["a tax line", "Tax"],
    ["the old one-word name", "AmazonBedrock"],
    ["the suffix alone with no model name", "(Amazon Bedrock Edition)"],
    ["the suffix in the middle", "Claude (Amazon Bedrock Edition) Extra"],
    ["an empty string", ""],
  ])("G5: %s does not", (_class, service) => {
    expect(isBedrockCostService(service)).toBe(false);
  });
});
