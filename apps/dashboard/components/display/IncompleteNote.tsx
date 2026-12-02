import { TriangleAlert } from "lucide-react";

type IncompleteNoteProps = {
  // `null`: the sum is incomplete but its distinct-model count is not known
  // (a figure summed from rows that each count their own models).
  count: number | null;
};

// Design System -- Price missing (unit PM1), PM-D2: a sum that leaves out
// models without a price says so with an icon and text, never colour alone.
export function IncompleteNote({ count }: IncompleteNoteProps) {
  if (count !== null && count <= 0) return null;

  return (
    <span className="text-muted-foreground inline-flex flex-wrap items-center gap-1 text-xs">
      <TriangleAlert className="size-3" aria-hidden="true" />
      <span className="font-medium">incomplete</span>
      {count === null ? null : (
        <span>
          {count === 1
            ? "1 model has no price today"
            : `${count} models have no price today`}
        </span>
      )}
    </span>
  );
}
