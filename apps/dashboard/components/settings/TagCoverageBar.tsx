// Phase 4.9b, TG-D3 (Design System — component inventory): the share of a
// team's tokens carrying a service tag, rounded down so 99.6% never reads
// 100%. No usage is not 0%.
export function TagCoverageBar({
  teamName,
  taggedTokens,
  totalTokens,
}: {
  teamName: string;
  taggedTokens: number;
  totalTokens: number;
}) {
  if (totalTokens === 0) {
    return (
      <div className="flex items-center justify-between gap-4 text-sm">
        <span>{teamName}</span>
        <span className="text-muted-foreground">No usage</span>
      </div>
    );
  }
  const percent = Math.floor((100 * taggedTokens) / totalTokens);
  return (
    <div className="flex items-center gap-4 text-sm">
      <span className="w-32 shrink-0 truncate md:w-48">{teamName}</span>
      <div
        role="meter"
        aria-label={`${teamName} tag coverage`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="bg-muted h-2 flex-1 overflow-hidden rounded-full"
      >
        <div className="bg-primary h-full" style={{ width: `${percent}%` }} />
      </div>
      <span className="w-12 text-right font-mono">{`${percent}%`}</span>
    </div>
  );
}
