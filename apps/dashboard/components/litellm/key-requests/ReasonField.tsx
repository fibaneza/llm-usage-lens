"use client";

import { KEY_REQUEST_REASON_MAX } from "./key-request-text";

// Source: LiteLLM spec -- "Key requests (L7)" flow 1 (reason of at most 280
// characters, shown back as text only).
export function ReasonField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      Reason (optional)
      <textarea
        value={value}
        maxLength={KEY_REQUEST_REASON_MAX}
        rows={3}
        onChange={(e) =>
          onChange(e.target.value.slice(0, KEY_REQUEST_REASON_MAX))
        }
        className="rounded-control border-input focus-visible:ring-focus-ring focus-visible:ring-offset-background border bg-transparent px-3 py-2 text-base font-normal outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 md:text-sm"
      />
      <span className="text-muted-foreground text-xs font-normal">
        {`${value.length}/${KEY_REQUEST_REASON_MAX}`}
      </span>
    </label>
  );
}
