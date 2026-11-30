const ABSENT = "—";

// Spend / total spend, one decimal; "—" when nothing was spent (T-OC12).
export const shareOf = (spend: number, total: number): number | null =>
  total > 0 ? (spend / total) * 100 : null;

export function ShareValue({
  share,
  bar,
}: {
  share: number | null;
  bar: boolean;
}) {
  if (share === null) return <>{ABSENT}</>;
  return (
    <span className="inline-flex items-center justify-end gap-2">
      {bar ? (
        <span
          aria-hidden="true"
          className="bg-muted inline-block h-1.5 w-16 overflow-hidden rounded-full"
        >
          <span
            className="bg-primary block h-full"
            style={{ width: `${Math.min(share, 100)}%` }}
          />
        </span>
      ) : null}
      <span>{`${share.toFixed(1)}%`}</span>
    </span>
  );
}
