"use client";

import { Download } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { withBasePath } from "@/lib/base-path";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)", UI (a
// labelled NativeSelect of the last 12 months and a Download CSV button on
// Management -> Team) and Route (month is a UTC YYYY-MM); test T-L8-8. Who
// sees it is the page's decision; the route enforces the role again. A
// same-origin link: the browser follows the route's Content-Disposition.
const MONTH_COUNT = 12;

// currentMonth is the server's UTC "YYYY-MM"; the browser clock is not used.
function lastMonths(currentMonth: string): string[] {
  const [year, mon] = currentMonth.split("-").map(Number) as [number, number];
  return Array.from({ length: MONTH_COUNT }, (_, back) => {
    const d = new Date(Date.UTC(year, mon - 1 - back, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

export function MonthlyStatementControl({
  currentMonth,
}: {
  currentMonth: string;
}) {
  const selectId = useId();
  const months = lastMonths(currentMonth);
  // Last month is the usual finance download.
  const [month, setMonth] = useState(months[1] ?? months[0] ?? "");
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={selectId} className="text-cell font-medium">
          Monthly statement
        </label>
        <NativeSelect
          id={selectId}
          className="w-40"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        >
          {months.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button asChild variant="outline" size="sm">
        <a
          href={withBasePath(
            `/api/finance/statement?month=${encodeURIComponent(month)}`,
          )}
          download
        >
          <Download aria-hidden />
          Download CSV
        </a>
      </Button>
    </div>
  );
}
