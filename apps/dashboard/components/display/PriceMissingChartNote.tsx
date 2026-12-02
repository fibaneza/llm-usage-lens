// Design System -- Price missing (unit PM1), PM-D3: a chart point is absent,
// not zero, and the chart says so.
export function PriceMissingChartNote() {
  return (
    <p className="text-muted-foreground mt-2 text-xs">
      A model with no price today has no point in this chart.
    </p>
  );
}
