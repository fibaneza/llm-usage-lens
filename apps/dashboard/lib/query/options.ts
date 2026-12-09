import {
  DepartmentDetailResponseSchema,
  DepartmentsResponseSchema,
  MeUsageResponseSchema,
  OverviewResponseSchema,
  RankingResponseSchema,
  ServicesResponseSchema,
  SyncStatusResultSchema,
  TeamDetailResponseSchema,
  TeamsResponseSchema,
  UsersResponseSchema,
} from "@llm-usage-lens/shared";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { z } from "zod";

import { ApiRequestError, fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Source: Design System — Caching Strategy, Client rows (PERF-2): an unused
// query stays 30 minutes; rollup-derived reads are stale after 10 minutes (a
// rollup changes only on a sync, which invalidates them: T-PF2-4); LiteLLM
// reads after 60 seconds; the sync status keeps its 5-minute refresh.
export const QUERY_GC_TIME_MS = 30 * 60_000;
export const ROLLUP_STALE_TIME_MS = 10 * 60_000;
export const LITELLM_STALE_TIME_MS = 60_000;
export const SYNC_STATUS_REFRESH_MS = 300_000;

type Params = Record<string, string>;

const qs = (params: Params) => new URLSearchParams(params).toString();

// A date-range read keeps the previous range's data on screen while the next
// one loads (the "updating" state; Design System — Caching Strategy).
function rollupRead<K extends readonly unknown[], T>(
  key: K,
  queryFn: () => Promise<T>,
) {
  const queryKey = key;
  return {
    queryKey,
    queryFn,
    staleTime: ROLLUP_STALE_TIME_MS,
    placeholderData: keepPreviousData,
  };
}

export const overviewQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.overview(params), () =>
    fetchApi(`/api/overview?${qs(params)}`, OverviewResponseSchema),
  );

export const rankingQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.ranking(params), () =>
    fetchApi(`/api/ranking?${qs(params)}`, RankingResponseSchema),
  );

export const departmentsQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.departments(params), () =>
    fetchApi(`/api/departments?${qs(params)}`, DepartmentsResponseSchema),
  );

export const departmentQueryOptions = (id: string, params: Params) =>
  rollupRead(queryKeys.rollups.department(id, params), () =>
    fetchApi(
      `/api/departments/${encodeURIComponent(id)}?${qs(params)}`,
      DepartmentDetailResponseSchema,
    ),
  );

export const teamsQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.teams(params), () =>
    fetchApi(`/api/teams?${qs(params)}`, TeamsResponseSchema),
  );

export const teamQueryOptions = (id: string, params: Params) =>
  rollupRead(queryKeys.rollups.team(id, params), () =>
    fetchApi(
      `/api/teams/${encodeURIComponent(id)}?${qs(params)}`,
      TeamDetailResponseSchema,
    ),
  );

export const servicesQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.services(params), () =>
    fetchApi(`/api/services?${qs(params)}`, ServicesResponseSchema),
  );

export const usersQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.users(params), () =>
    fetchApi(`/api/users?${qs(params)}`, UsersResponseSchema),
  );

export const meUsageQueryOptions = (params: Params) =>
  rollupRead(queryKeys.rollups.meUsage(params), () =>
    fetchApi(`/api/me/usage?${qs(params)}`, MeUsageResponseSchema),
  );

export const syncStatusQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.syncStatus.all,
    queryFn: () => fetchApi("/api/sync-status", SyncStatusResultSchema),
    staleTime: SYNC_STATUS_REFRESH_MS,
    refetchInterval: SYNC_STATUS_REFRESH_MS,
  });

export type LiteLLMResult<T> =
  | { status: "ok"; data: T }
  | { status: "unavailable" };

// The audit log is Enterprise-only: a 403 OPERATION_UNAVAILABLE is the named
// edition state (LiteLLM spec -- Audit, D-LF2), distinct from an outage.
export type LiteLLMEditionResult<T> =
  | LiteLLMResult<T>
  | { status: "needs-enterprise" };

// An outage (503 LITELLM_UNAVAILABLE) is a handled, section-level state
// (Design System -- LiteLLM Page, States); every other error bubbles to the
// section's ErrorBoundary (Rule 60.17).
export function litellmQueryOptions<S extends z.ZodType>(
  key: readonly string[],
  path: string,
  schema: S,
  editionState = false,
) {
  return queryOptions({
    queryKey: queryKeys.litellm.read(...key),
    staleTime: LITELLM_STALE_TIME_MS,
    queryFn: async (): Promise<LiteLLMEditionResult<z.output<S>>> => {
      try {
        return { status: "ok", data: await fetchApi(path, schema) };
      } catch (error) {
        if (
          error instanceof ApiRequestError &&
          error.code === "LITELLM_UNAVAILABLE"
        ) {
          return { status: "unavailable" };
        }
        if (
          editionState &&
          error instanceof ApiRequestError &&
          error.code === "OPERATION_UNAVAILABLE"
        ) {
          return { status: "needs-enterprise" };
        }
        throw error;
      }
    },
  });
}
