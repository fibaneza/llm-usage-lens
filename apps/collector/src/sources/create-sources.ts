import type { BedrockPriceEntry } from "@llm-usage-lens/shared";

import type { CollectorConfig } from "../config";
import type { CostSource, HourlySource, UsageProvider } from "../ports";

// Source: implementation-phases - Round 5. The Cost Explorer, CloudWatch and
// CloudTrail Lake adapters are unit CL4, built against the user's captured
// simulator data; until then the deployed entry has no source to call. The
// stack is synthesised only (CL5), and the deploy waits for CL4, PR1 and
// CL6, so this refusal is never reached in a deployed run.
export type CollectorSources = {
  costs: CostSource;
  cloudWatch: UsageProvider;
  cloudTrail: UsageProvider;
  hourly: HourlySource;
  prices: readonly BedrockPriceEntry[];
};

export function createSources(_config: CollectorConfig): CollectorSources {
  throw new Error(
    "The collector source adapters are not built yet (unit CL4); the collector cannot run.",
  );
}
