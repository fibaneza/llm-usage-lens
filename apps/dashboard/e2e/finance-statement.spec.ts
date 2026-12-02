import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)": Route
// (text/csv attachment), Columns (the 13 columns), UI (Monthly statement
// control on Management -> Team), test T-L8-8 ("E2E: an admin downloads last
// month's file"). Control presence by role and the month list are component
// tests (MonthlyStatementControl.test.tsx, page.test.tsx); the figures are in
// finance-statement.integration.test.ts. The route reads whatever the e2e
// dev server holds; LiteLLM is not configured there, which the statement
// tolerates (T-L8-7), so only the shape is asserted.
const HEADER =
  "month,department,team,row_type,bedrock_cost_usd,bedrock_days_finalised,days_in_month,provisional,litellm_reported_usd,litellm_source,combined_usd,gateway_reconciliation_usd,note";

function lastMonthUtc(): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

test.describe("Management -> Team: Monthly statement (L8)", () => {
  test("T-L8-8: an admin downloads last month's statement from the team list", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await page.goto("/dashboard/manage/team");
    await waitForHydration(page);

    const month = lastMonthUtc();
    const select = page.getByRole("combobox", { name: /month/i });
    await expect(select).toHaveValue(month);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Download CSV" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    expect(download.suggestedFilename()).toContain(month);

    const path = await download.path();
    expect(path).not.toBeNull();
    const lines = (await readFile(path, "utf8"))
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
    expect(lines[0]).toBe(HEADER);
    // An organisation statement ends with its total row.
    expect(lines.at(-1)).toContain(",total,");
  });
});
