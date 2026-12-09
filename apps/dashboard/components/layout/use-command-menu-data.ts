"use client";

import {
  DepartmentsResponseSchema,
  OrgUnitsSchema,
  ServicesResponseSchema,
  TeamsResponseSchema,
  UsersResponseSchema,
} from "@llm-usage-lens/shared";
import { useQuery } from "@tanstack/react-query";
import { useQueryStates } from "nuqs";
import { useMemo, useState } from "react";

import { useDefaultPreset } from "@/components/providers/DefaultPresetProvider";
import { resolveUrlRange } from "@/lib/date-range";
import { dateRangeSearchParams } from "@/lib/date-range-search-params";
import { navGroupsFor, type NavScope } from "@/lib/nav";
import { fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

export type EntityGroupKey = "departments" | "teams" | "services" | "users";

export type CommandEntry = {
  key: string;
  name: string;
  kind: string;
  href: string;
};

export type EntityGroup = {
  key: EntityGroupKey;
  heading: string;
  status: "pending" | "error" | "ready";
  entries: CommandEntry[];
};

const DEPARTMENTS_HREF = "/dashboard/departments";
const MANAGE_TEAM_HREF = "/dashboard/manage/team";

// P5C-D1/D2 (Design System - CommandMenu with real data): the menu reads the
// list routes the pages use, with the pages' own query keys, from the first
// open on, and only for a group the caller's navigation shows (Rule 10.3).
export function useCommandMenuData(scope: NavScope, open: boolean) {
  const [opened, setOpened] = useState(false);
  // Fetch from the render that first opens the menu, never before.
  if (open && !opened) setOpened(true);

  const [{ dateFrom, dateTo }] = useQueryStates(dateRangeSearchParams);
  const defaultPreset = useDefaultPreset();
  const params = useMemo(() => {
    const range = resolveUrlRange(dateFrom, dateTo, undefined, defaultPreset);
    return { dateFrom: range.dateFrom, dateTo: range.dateTo };
  }, [dateFrom, dateTo, defaultPreset]);

  const hrefs = new Set(
    navGroupsFor(scope).flatMap((g) => g.items.map((i) => i.href)),
  );
  const global = hrefs.has(DEPARTMENTS_HREF);
  const lead = !global && hrefs.has(MANAGE_TEAM_HREF);
  const qs = new URLSearchParams(params).toString();

  const departments = useQuery({
    queryKey: queryKeys.rollups.departments(params),
    queryFn: () =>
      fetchApi(`/api/departments?${qs}`, DepartmentsResponseSchema),
    enabled: (opened || open) && global,
  });
  const teams = useQuery({
    queryKey: queryKeys.rollups.teams(params),
    queryFn: () => fetchApi(`/api/teams?${qs}`, TeamsResponseSchema),
    enabled: (opened || open) && global,
  });
  const services = useQuery({
    queryKey: queryKeys.rollups.services(params),
    queryFn: () => fetchApi(`/api/services?${qs}`, ServicesResponseSchema),
    enabled: (opened || open) && global,
  });
  const users = useQuery({
    queryKey: queryKeys.rollups.users(params),
    queryFn: () => fetchApi(`/api/users?${qs}`, UsersResponseSchema),
    enabled: (opened || open) && global,
  });
  const orgUnits = useQuery({
    queryKey: queryKeys.access.orgUnits,
    queryFn: () => fetchApi("/api/access/org-units", OrgUnitsSchema),
    enabled: (opened || open) && lead,
  });

  const status = (q: { isError: boolean; isSuccess: boolean }) =>
    q.isError ? "error" : q.isSuccess ? "ready" : "pending";

  const groups: EntityGroup[] = [];
  if (global) {
    groups.push(
      {
        key: "departments",
        heading: "Departments",
        status: status(departments),
        entries: (departments.data?.departments ?? []).map((d) => ({
          key: d.departmentId,
          name: d.departmentName,
          kind: "Department",
          href: `/dashboard/departments/${encodeURIComponent(d.departmentId)}`,
        })),
      },
      {
        key: "teams",
        heading: "Teams",
        status: status(teams),
        entries: (teams.data?.teams ?? []).map((t) => ({
          key: t.teamId,
          name: t.teamName,
          kind: "Team",
          href: `/dashboard/teams/${encodeURIComponent(t.teamId)}`,
        })),
      },
      {
        key: "services",
        heading: "Services",
        status: status(services),
        entries: (services.data?.services ?? []).map((s) => ({
          key: s.serviceName,
          name: s.serviceName,
          kind: "Service",
          href: "/dashboard/services",
        })),
      },
      {
        key: "users",
        heading: "Users",
        status: status(users),
        entries: (users.data?.users ?? []).map((u) => ({
          key: u.userId,
          name: u.userId,
          kind: "User",
          href: "/dashboard/users",
        })),
      },
    );
  } else if (lead) {
    groups.push({
      key: "teams",
      heading: "Teams",
      status: status(orgUnits),
      entries: (orgUnits.data?.teams ?? []).map((t) => ({
        key: t.id,
        name: t.name,
        kind: "Team",
        href: `${MANAGE_TEAM_HREF}/${encodeURIComponent(t.id)}`,
      })),
    });
  }
  return groups;
}
