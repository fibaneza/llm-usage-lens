import { trace } from "@opentelemetry/api";
import { type CSSProperties, type ReactNode, Suspense } from "react";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppSidebar, AppSidebarFallback } from "@/components/layout/AppSidebar";
import { SyncInvalidator } from "@/components/status/SyncInvalidator";
import { DefaultPresetProvider } from "@/components/providers/DefaultPresetProvider";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { scopeFor } from "@/lib/api/scoped-rollups";
import { getAppConfig } from "@/lib/config/app-config";
import { resolveDefaultDateRange } from "@/lib/config/resolvers";
import { managementAccessFor } from "@/lib/manage-access";
import { getRequestSession } from "@/lib/request-session";
import type { NavScope } from "@/lib/nav";

// Shell: a collapsible sidebar (brand + grouped nav) beside the content inset.
// The inset opens with its own top bar (page title + sync status, account
// actions); the content container fills the inset with no page-level
// max-width and gutters of 16 / 24 / 32px (Design System — Layout: Structure).
// The 1440 breakpoint is written in rem (min-[90rem]) so it sorts after the
// rem-based lg: utilities in the compiled CSS. --header-height aligns the
// sidebar's brand header with the inset's top bar. Every dashboard page renders
// here.
async function navScopeOrUndefined(): Promise<NavScope | undefined> {
  try {
    const session = await getRequestSession();
    if (!session) return undefined;
    const full = await scopeFor(session, []);
    const access = await managementAccessFor(session);
    // Only the nav fields cross to the client: usage keys and visibility stay
    // on the server. Management and Settings follow the one capability
    // function (slice B2, B2-1); Audit shows when either source is readable.
    return {
      global: full.global,
      memberTeamId: full.memberTeamId,
      teamScopes: full.teamScopes,
      departmentScopes: full.departmentScopes,
      management: {
        team: access.team,
        teamUsage: access.teamUsage,
        litellm: access.litellm,
        users: access.users,
        audit: access.audit.app || access.audit.gateway,
        settings: access.settings,
      },
    };
  } catch (error) {
    trace
      .getActiveSpan()
      ?.recordException(
        error instanceof Error ? error : new Error("nav scope read failed"),
      );
    return {
      global: false,
      memberTeamId: null,
      teamScopes: new Set<string>(),
      departmentScopes: new Set<string>(),
      management: {
        team: false,
        teamUsage: false,
        litellm: false,
        users: false,
        audit: false,
        settings: false,
      },
    };
  }
}

export default async function DashboardLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  // The sidebar lists only the caller's destinations (Phase 4R.5). The scope
  // is read per request from the stored authorization data (Rule 60.10). If
  // the read fails the shell fails closed on authorization: it renders the
  // no-team rail rather than the bare one (Rules 40.4, 60.12), every page
  // still enforces access itself, and the error is recorded on the active
  // span (Rule 60.17).
  const scope = await navScopeOrUndefined();
  // Resolved from config.yaml on the server and passed down (System
  // Architecture — Configuration file, A10, A11).
  const config = getAppConfig();
  const defaultPreset = resolveDefaultDateRange(config).value;
  return (
    <DefaultPresetProvider preset={defaultPreset}>
      {/* WCAG 2.4.1 (Design System - Route-level states, T-UI1-5): the first
          tab stop; hidden until focused. */}
      <a
        href="#main-content"
        className="bg-primary text-primary-foreground focus-visible:ring-focus-ring rounded-control max-md:focus:min-h-touch sr-only z-50 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2 focus-visible:ring-2 focus-visible:ring-offset-2 max-md:focus:inline-flex max-md:focus:items-center"
      >
        Skip to content
      </a>
      {/* Rollup queries refetch when a new sync lands; only for callers who
          see the sync status, so no one else gets the extra request. */}
      {scope?.global === true ? <SyncInvalidator /> : null}
      <SidebarProvider style={{ "--header-height": "3.5rem" } as CSSProperties}>
        {/* AppSidebar reads the URL via useSearchParams (issue #75 — carries the
          date range onto nav links), so it sits under Suspense for static
          prerender (Rule 60.12); the fallback is the same rail with bare hrefs. */}
        <Suspense fallback={<AppSidebarFallback scope={scope} />}>
          <AppSidebar scope={scope} />
        </Suspense>
        <SidebarInset className="min-w-0">
          <AppHeader scope={scope} />
          <main
            id="main-content"
            tabIndex={-1}
            className="focus-visible:ring-focus-ring w-full flex-1 p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset md:p-6 min-[90rem]:p-8"
          >
            {children}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </DefaultPresetProvider>
  );
}
