import { describe, expect, it } from "vitest";

import { BEDROCK_PRICES_AP_SOUTHEAST_2 } from "./bedrock-ap-southeast-2";
import { BedrockPriceTableSchema } from "./price-table";

// System Architecture - Price table (effective-dated), unit CL2 decision
// 2026-12-01: the shipped table has no production entry; an agent never
// invents a price. A person adds entries from the pricing page, in a reviewed
// change that also updates this test.
describe("BEDROCK_PRICES_AP_SOUTHEAST_2 (Price table - Location and shape)", () => {
  it("is empty until a person adds entries from the pricing page", () => {
    expect(BEDROCK_PRICES_AP_SOUTHEAST_2).toEqual([]);
  });

  it("passes the table validation", () => {
    expect(
      BedrockPriceTableSchema.safeParse(BEDROCK_PRICES_AP_SOUTHEAST_2).success,
    ).toBe(true);
  });
});
