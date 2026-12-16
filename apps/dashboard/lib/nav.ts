import {
  Boxes,
  Building2,
  CircleUser,
  FileClock,
  LayoutDashboard,
  Network,
  Settings,
  Trophy,
  User,
  UserSearch,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";

import type { Scope } from "@/lib/auth/policy";

export type NavItem = {
  // Short label shown in the sidebar rail.
  title: string;
  // Descriptive heading shown in the top bar (the rail says "Overview", the
  // page heading says "Cost overview").
  pageTitle: string;
  href: string;
  icon: LucideIcon;
};

export type NavGroup = {
  label: string;
  items: readonly NavItem[];
};

export const LITELLM_AREA_HREF = "/dashboard/manage/litellm";
export const TEAM_USAGE_HREF = "/dashboard/team-usage";
// M2 landed /dashboard/team-usage; the item shows per management.teamUsage (MI-D1, MI-D7).
export const TEAM_USAGE_ROUTE = true;

const USAGE_GROUP_LABEL = "Usage";
const MANAGEMENT_GROUP_LABEL = "Management";

// Sidebar navigation (Design System - Navigation (Sidebar)): Usage is the
// organisation-level cost views followed by the caller's own usage (last),
// Management is the gateway page, Administration holds Settings. The
// two detail routes (departments/[id], teams/[id]) are reached by drill-down
// and are intentionally absent.
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    label: USAGE_GROUP_LABEL,
    items: [
      {
        title: "Overview",
        pageTitle: "Cost overview",
        href: "/dashboard",
        icon: LayoutDashboard,
      },
      {
        title: "My usage",
        pageTitle: "My usage",
        href: "/dashboard/me",
        icon: CircleUser,
      },
      ...(TEAM_USAGE_ROUTE
        ? [
            {
              title: "Team usage",
              pageTitle: "Team usage",
              href: TEAM_USAGE_HREF,
              icon: Users,
            },
          ]
        : []),
      {
        title: "Ranking",
        pageTitle: "Cost ranking",
        href: "/dashboard/ranking",
        icon: Trophy,
      },
      {
        title: "Cost by department",
        pageTitle: "Cost by department",
        href: "/dashboard/departments",
        icon: Building2,
      },
      {
        title: "Cost by team",
        pageTitle: "Cost by team",
        href: "/dashboard/teams",
        icon: UsersRound,
      },
      {
        title: "Cost by service",
        pageTitle: "Cost by service",
        href: "/dashboard/services",
        icon: Boxes,
      },
      {
        title: "Cost by user",
        pageTitle: "Cost by user",
        href: "/dashboard/users",
        icon: User,
      },
    ],
  },
  {
    label: MANAGEMENT_GROUP_LABEL,
    items: [
      {
        title: "Users",
        pageTitle: "Users",
        href: "/dashboard/manage/users",
        icon: UserSearch,
      },
      {
        title: "Team",
        pageTitle: "Team management",
        href: "/dashboard/manage/team",
        icon: UsersRound,
      },
      {
        title: "LiteLLM",
        pageTitle: "LiteLLM",
        href: LITELLM_AREA_HREF,
        icon: Network,
      },
      {
        title: "Audit",
        pageTitle: "Audit log",
        href: "/dashboard/manage/audit",
        icon: FileClock,
      },
    ],
  },
  {
    label: "Administration",
    items: [
      {
        title: "Settings",
        pageTitle: "Settings",
        href: "/dashboard/settings",
        icon: Settings,
      },
    ],
  },
];

// Flat list of every destination - consumed by the PageTitle lookup.
export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap(
  (group) => group.items,
);

// A page's document title comes from the same source as the top bar's page
// title; the root layout's template adds the app name (Design System -
// Route-level states, T-UI1-4). A detail page uses its section's title.
export function pageMetadata(href: string): Metadata {
  const item = NAV_ITEMS.find((entry) => entry.href === href);
  if (!item) throw new Error(`No nav item for ${href}`);
  return { title: item.pageTitle };
}

// Routes with no rail item (Account) title their document the same way.
export function offRailMetadata(title: string): Metadata {
  return { title };
}

// Overview owns the exact "/dashboard" path; every other link also matches its
// nested detail routes (e.g. /dashboard/teams/123 highlights Cost by team).
export function isNavItemActive(pathname: string, href: string): boolean {
  const path = href.split("?")[0] ?? href;
  if (path === "/dashboard") {
    return pathname === "/dashboard";
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

// Which Management pages and Settings the caller may open, resolved on the
// server (lib/manage-access.ts) and passed down as plain flags. Absent flags
// mean false: the nav fails closed (slice B2, B2-1, B2-2).
export type ManagementNav = {
  team: boolean;
  teamUsage: boolean;
  litellm: boolean;
  users: boolean;
  audit: boolean;
  settings: boolean;
};

export type NavScope = Pick<
  Scope,
  "global" | "memberTeamId" | "teamScopes" | "departmentScopes"
> & { management?: ManagementNav };

const MY_USAGE_HREF = "/dashboard/me";

const MANAGEMENT_FLAG_BY_HREF: Readonly<Record<string, keyof ManagementNav>> = {
  "/dashboard/manage/team": "team",
  [LITELLM_AREA_HREF]: "litellm",
  "/dashboard/manage/users": "users",
  "/dashboard/manage/audit": "audit",
  "/dashboard/settings": "settings",
};

// The one nav filter (sidebar, PageTitle and CommandMenu share it). The Usage
// group is organisation-level except My usage, so non-global callers keep only
// My usage there; every Management item and Settings follows its server-
// resolved flag, and a group with no item is not rendered (Access Control -
// Navigation and landing by role; Design System - Navigation (Sidebar)).
export function navGroupsFor(scope: NavScope): readonly NavGroup[] {
  const management = scope.management;
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (group.label === USAGE_GROUP_LABEL) {
        if (item.href === MY_USAGE_HREF) return true;
        if (item.href === TEAM_USAGE_HREF)
          return TEAM_USAGE_ROUTE && management?.teamUsage === true;
        return scope.global;
      }
      const flag = MANAGEMENT_FLAG_BY_HREF[item.href];
      return flag !== undefined && management?.[flag] === true;
    }),
  })).filter((group) => group.items.length > 0);
}

export function landingPathFor(scope: NavScope): string {
  return scope.global ? "/dashboard" : "/dashboard/me";
}

// Carries an awaited searchParams object onto a redirect target, repeating
// array values and dropping undefined ones (Design System - Routes and
// redirects).
export function withSearchParams(
  target: string,
  params: Readonly<Record<string, string | string[] | undefined>>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) {
      query.append(key, v);
    }
  }
  const text = query.toString();
  return text === "" ? target : `${target}?${text}`;
}
