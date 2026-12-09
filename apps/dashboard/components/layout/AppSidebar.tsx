"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Gauge, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { useDefaultPreset } from "@/components/providers/DefaultPresetProvider";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { withDateRange } from "@/lib/date-range-search-params";
import { isNavItemActive, navGroupsFor, type NavScope } from "@/lib/nav";
import { primaryQueryFor } from "@/lib/query/prefetch";

// Active nav links render as a filled indigo pill (design reference). twMerge
// lets these override the primitive's default `sidebar-accent` active styling.
const NAV_LINK_CLASS =
  "h-9 rounded-lg font-medium data-[active=true]:bg-sidebar-primary data-[active=true]:text-sidebar-primary-foreground data-[active=true]:shadow-sm data-[active=true]:hover:bg-sidebar-primary data-[active=true]:hover:text-sidebar-primary-foreground";

// No scope (signed out, or a bare render) fails closed to the non-global view
// (goal 2.3; same default as CommandMenu); the pages enforce access regardless.
const NON_GLOBAL_SCOPE: NavScope = {
  global: false,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
};

// Maps a destination path to the href actually used in the rail — the wrapper
// passes one that appends the active date range (issue #75); the fallback passes
// identity (bare paths) for the pre-hydration render.
type ToHref = (href: string) => string;

// Reads the active global date range and carries it onto every link so the
// filter survives navigation between menus (issue #75). `useSearchParams` opts
// the subtree into client rendering, so the dashboard layout renders this inside
// a Suspense boundary with `AppSidebarFallback` (Rule 60.12).
export function AppSidebar({ scope }: { scope?: NavScope }) {
  const searchParams = useSearchParams();
  return (
    <SidebarNav
      toHref={(href) => withDateRange(href, searchParams)}
      searchParams={searchParams}
      scope={scope}
    />
  );
}

// Suspense fallback: the same rail with bare hrefs, shown only until the search
// params resolve on the client. Carries no params (none are known yet), so there
// is no layout shift versus the resolved sidebar.
export function AppSidebarFallback({ scope }: { scope?: NavScope }) {
  return <SidebarNav toHref={(href) => href} scope={scope} />;
}

function SidebarNav({
  toHref,
  scope,
  searchParams,
}: {
  toHref: ToHref;
  scope?: NavScope;
  searchParams?: { get(name: string): string | null };
}) {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const defaultPreset = useDefaultPreset();
  const navGroups = navGroupsFor(scope ?? NON_GLOBAL_SCOPE);
  const { state, isMobile, toggleSidebar, setOpenMobile } = useSidebar();

  // The toggle is named for the action it performs (WCAG 4.1.2, Rule 60.30). In
  // the mobile sheet it always closes an expanded sheet, whatever the stale
  // desktop `state`. Hydration-safe: `state` starts "expanded" on server and
  // client alike, so the first render reads "Collapse" with or without isMobile.
  const toggleCollapses = isMobile || state === "expanded";
  const toggleLabel = toggleCollapses ? "Collapse" : "Expand";
  const ToggleIcon = toggleCollapses ? PanelLeftClose : PanelLeftOpen;

  // The layout persists across client navigations, so the mobile sheet's open
  // state would otherwise outlive the click that navigated away. A no-op on
  // desktop, where the mobile state is already closed.
  const closeMobileSheet = () => setOpenMobile(false);

  // Prefetch on intent (Design System — Caching Strategy, PERF-2): the link's
  // page's one primary query starts on hover or focus; a fresh entry is not
  // refetched (the query's staleTime), a failure is left to the page.
  const prefetch = (href: string) => {
    const options = primaryQueryFor(href, searchParams, defaultPreset);
    if (options !== null) void queryClient.prefetchQuery(options);
  };

  return (
    <Sidebar collapsible="icon" className="border-sidebar-border">
      {/* Brand lives at the top of the rail (design reference); the mark stays
          visible when the rail collapses to icon width, the wordmark hides. */}
      <SidebarHeader className="border-sidebar-border h-(--header-height) justify-center border-b">
        <Link
          href={toHref("/dashboard")}
          onClick={closeMobileSheet}
          className="flex items-center gap-2.5 px-1"
          aria-label="LLM Usage Lens — go to overview"
        >
          <div className="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg">
            <Gauge className="size-5" />
          </div>
          <span className="leading-none font-semibold group-data-[collapsible=icon]:hidden">
            LLM Usage Lens
          </span>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Primary" className="flex flex-col gap-2">
          {navGroups.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = isNavItemActive(pathname, item.href);
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton
                          asChild
                          isActive={active}
                          tooltip={item.title}
                          className={NAV_LINK_CLASS}
                        >
                          <Link
                            href={toHref(item.href)}
                            onClick={closeMobileSheet}
                            onPointerEnter={() => prefetch(item.href)}
                            onFocus={() => prefetch(item.href)}
                            aria-current={active ? "page" : undefined}
                          >
                            <Icon />
                            <span>{item.title}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>

      <SidebarFooter className="border-sidebar-border border-t">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={toggleSidebar}
              tooltip={toggleLabel}
              className="h-9 rounded-lg"
            >
              <ToggleIcon />
              <span>{toggleLabel}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
