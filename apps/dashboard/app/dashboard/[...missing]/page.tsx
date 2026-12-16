import { notFound } from "next/navigation";

// Next renders the root not-found for a URL no route matches, which has no
// shell. This catch-all gives a missing /dashboard path the dashboard layout
// and its not-found page, still with status 404 (Design System - Route-level
// states, unit UI1, T-UI1-1).
export default function MissingDashboardPage(): never {
  notFound();
}
