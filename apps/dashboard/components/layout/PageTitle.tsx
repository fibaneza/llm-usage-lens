"use client";

import { usePathname } from "next/navigation";

import {
  isNavItemActive,
  NAV_ITEMS,
  navGroupsFor,
  type NavScope,
} from "@/lib/nav";
import { cn } from "@/lib/utils";

// The descriptive page heading, derived from the active nav item — the page's
// single <h1> (the route pages render content without a duplicate heading). Uses
// the nav item's `pageTitle` so the heading is more informative than the short
// sidebar label (design reference — "Cost overview", not "Overview").
// Routes with no rail item (Design System - Navigation (Sidebar), Account row).
const OFF_RAIL_TITLES: readonly { href: string; title: string }[] = [
  { href: "/dashboard/account", title: "Account" },
];

const NOT_FOUND_TITLE = "Page not found";

// With a scope, a route the caller's nav does not list reads "Page not found",
// never its real title, so a hidden route leaks nothing (Design System -
// Route-level states, UI1; Access Control - the hidden 404).
export function PageTitle({
  className,
  scope,
}: {
  className?: string;
  scope?: NavScope;
}) {
  const pathname = usePathname();
  const active = NAV_ITEMS.find((item) => isNavItemActive(pathname, item.href));
  const offRail = OFF_RAIL_TITLES.find((item) =>
    isNavItemActive(pathname, item.href),
  );

  const visible =
    !scope ||
    !active ||
    navGroupsFor(scope).some((group) =>
      group.items.some((item) => item.href === active.href),
    );
  const title = !visible
    ? NOT_FOUND_TITLE
    : (active?.pageTitle ??
      offRail?.title ??
      (scope ? NOT_FOUND_TITLE : "Dashboard"));

  return (
    <h1
      title={title}
      className={cn(
        // Wraps below md; from md it stays on one line and the top bar wraps
        // its controls instead of cutting the title (RV-D6, D4).
        "text-foreground text-lg font-semibold tracking-tight md:whitespace-nowrap",
        className,
      )}
    >
      {title}
    </h1>
  );
}
