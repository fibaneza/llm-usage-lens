import { classifyUsageType } from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import { CAPTURE_DIRS, loadCaptured } from "../../test/support/captured";

// T-CL26 (implementation plan 20261201): every captured usage-type string
// classifies as the spec's table records. System Architecture - Ground-truth
// G5/G6 (Anthropic Marketplace rows carry the model in SERVICE only; Amazon
// models and guardrails carry it in the usage type) and Cost Explorer
// USAGE_TYPE classification rows 1, 12, 13.
type Page = { ResultsByTime: { Groups: { Keys: string[] }[] }[] };
const BEDROCK_FAMILY = /^APS2-(MP:|NovaMicro-|Guardrail-)/;
const SONNET = "Claude Sonnet 4.6 (Amazon Bedrock Edition)";

const expected: Record<string, ReturnType<typeof classifyUsageType>> = {
  "APS2-NovaMicro-input-tokens": { kind: "model", key: "other" },
  "APS2-NovaMicro-output-tokens": { kind: "model", key: "other" },
  "APS2-Guardrail-ContentPolicyUnitsConsumed": {
    kind: "nonModel",
    category: "guardrails",
  },
  "APS2-Guardrail-SensitiveInformationPolicyPaidUnitsConsumed": {
    kind: "nonModel",
    category: "guardrails",
  },
  "APS2-Guardrail-TopicPolicyUnitsConsumed": {
    kind: "nonModel",
    category: "guardrails",
  },
  "APS2-Guardrail-WordPolicyUnitsConsumed": {
    kind: "nonModel",
    category: "guardrails",
  },
  "APS2-MP:APS2_InputTokenCount-Units": { kind: "model", key: "claude-sonnet" },
  "APS2-MP:APS2_OutputTokenCount-Units": {
    kind: "model",
    key: "claude-sonnet",
  },
};

describe("T-CL26 captured Bedrock usage types classify as recorded (G6)", () => {
  const seen = new Set<string>();
  for (const dir of CAPTURE_DIRS) {
    for (const page of loadCaptured<Page>(
      dir,
      "ce-cost-by-account-usage-type.json",
    )) {
      for (const bucket of page.ResultsByTime) {
        for (const group of bucket.Groups) {
          const usageType = group.Keys[1];
          if (usageType && BEDROCK_FAMILY.test(usageType)) seen.add(usageType);
        }
      }
    }
  }

  it("both captures hold exactly the eight Bedrock usage-type strings the spec records", () => {
    expect([...seen].sort()).toEqual(Object.keys(expected).sort());
  });

  it.each(Object.entries(expected))("%s", (usageType, result) => {
    expect(classifyUsageType(usageType, SONNET)).toEqual(result);
  });
});
