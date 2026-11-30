"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

import { FieldHelp } from "@/components/display/FieldHelp";
import { Button } from "@/components/ui/button";

type CursorPagerProps = {
  firstRow: number;
  lastRow: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  searchedTo?: string;
  onContinue?: () => void;
  busy?: boolean;
};

// Design System - "Audit, round 4" (unit AD1, T-AD4): Previous and Next with
// "Rows a-b" and no total (a cursor read has none); a search stopped by the
// scan limit adds "Searched to <day>" and Continue. The controls wrap and
// reach the 44px touch floor below md through the shared Button.
export function CursorPager({
  firstRow,
  lastRow,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  searchedTo,
  onContinue,
  busy = false,
}: CursorPagerProps) {
  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        {lastRow >= firstRow ? (
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {`Rows ${firstRow}–${lastRow}`}
          </span>
        ) : null}
        {searchedTo ? (
          <>
            <span className="text-muted-foreground font-mono text-xs tabular-nums">
              {`Searched to ${searchedTo}`}
            </span>
            <FieldHelp field="Searched to">
              The search stopped after 2,000 records; Continue searches older
              days
            </FieldHelp>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onContinue}
            >
              Continue
            </Button>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !hasPrevious}
          onClick={onPrevious}
        >
          <ChevronLeft aria-hidden />
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !hasNext}
          onClick={onNext}
        >
          Next
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
