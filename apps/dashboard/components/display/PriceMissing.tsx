import { FieldHelp } from "@/components/display/FieldHelp";

// Design System -- Price missing (unit PM1), PM-D1: one model's cell, row or KPI
// shows this text, never `$0.00`; the help explains why.
export function PriceMissing() {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-0.5">
      <span>Price missing</span>
      <FieldHelp field="price missing">
        No list price is recorded for this model yet. The cost appears once Cost
        Explorer reports it.
      </FieldHelp>
    </span>
  );
}
