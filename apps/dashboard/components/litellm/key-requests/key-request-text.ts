import type { KeyRequestView } from "@llm-usage-lens/shared";

import { formatUsd } from "@/components/charts/chart-data";
import { formatCount } from "@/components/litellm/organisation/format";

export const KEY_REQUEST_REASON_MAX = 280;

export const requesterName = (r: KeyRequestView) =>
  r.requester.displayName ?? r.requester.email ?? r.requester.oid;

// What was asked for, as plain strings the callers render as text.
export function requestedLimits(r: KeyRequestView): string[] {
  const parts = [`${r.expiryDays} ${r.expiryDays === 1 ? "day" : "days"}`];
  if (r.maxBudget !== null) {
    parts.push(
      `${formatUsd(r.maxBudget)}${r.budgetDuration ? ` per ${r.budgetDuration}` : ""}`,
    );
  }
  if (r.rpmLimit !== null) parts.push(`${r.rpmLimit} requests/min`);
  if (r.tpmLimit !== null) {
    parts.push(`${formatCount(r.tpmLimit)} tokens/min`);
  }
  return parts;
}
