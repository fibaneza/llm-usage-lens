import { BEDROCK_PRICES_AP_SOUTHEAST_2 } from "@llm-usage-lens/shared";
import type { BedrockPriceEntry } from "@llm-usage-lens/shared";

import type { CollectorConfig } from "../config";
import type { CostSource, HourlySource, Logger, UsageProvider } from "../ports";
import { createAwsClients } from "./aws-clients";
import { createCloudTrailLakeSource } from "./cloudtrail-lake";
import { createCloudWatchSource } from "./cloudwatch";
import { createCostExplorerSource } from "./cost-explorer";
import { createProfileResolver } from "./profile-resolver";

// Source: System Architecture - Collector code layout. The clients use the
// default credential chain; nothing here calls AWS until a port is used.
export type CollectorSources = {
  costs: CostSource;
  cloudWatch: UsageProvider;
  cloudTrail: UsageProvider;
  hourly: HourlySource;
  prices: readonly BedrockPriceEntry[];
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createSources(
  config: CollectorConfig,
  logger?: Logger,
): CollectorSources {
  const clients = createAwsClients(config);
  const resolver = createProfileResolver({ client: clients.bedrock });
  const cloudWatch = createCloudWatchSource({
    client: clients.cloudWatch,
    resolver,
  });
  return {
    costs: createCostExplorerSource({ client: clients.costExplorer }),
    cloudWatch,
    hourly: cloudWatch,
    cloudTrail: createCloudTrailLakeSource({
      client: clients.cloudTrail,
      eventDataStoreId: config.eventDataStoreId,
      resolver,
      wait: sleep,
      ...(logger ? { logger } : {}),
    }),
    prices: BEDROCK_PRICES_AP_SOUTHEAST_2,
  };
}
