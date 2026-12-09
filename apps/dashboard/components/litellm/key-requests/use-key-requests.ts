"use client";

import { KeyRequestListResponseSchema } from "@llm-usage-lens/shared";
import { useQueryClient } from "@tanstack/react-query";

import { useLiteLLMQueryState } from "../use-litellm-query";
import { withRefreshRound } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

export const KEY_REQUESTS_PATH = "/api/litellm/key-requests";

// Source: LiteLLM spec -- "Key requests (L7)" flow 9. The list holds no key
// value (KeyRequestViewSchema has no such field), so it is safe in the cache.
export function useMyKeyRequests() {
  return useLiteLLMQueryState(
    ["key-requests"],
    KEY_REQUESTS_PATH,
    KeyRequestListResponseSchema,
  );
}

export function useTeamKeyRequests(teamId: string) {
  return useLiteLLMQueryState(
    ["key-requests", "team", teamId],
    `${KEY_REQUESTS_PATH}?teamId=${encodeURIComponent(teamId)}`,
    KeyRequestListResponseSchema,
  );
}

export function useRefreshKeyRequests() {
  const client = useQueryClient();
  return () =>
    withRefreshRound(() =>
      client.invalidateQueries({ queryKey: queryKeys.litellm.keyRequests }),
    );
}

export const requestActionPath = (
  id: string,
  action: "approve" | "reject" | "reveal",
) => `${KEY_REQUESTS_PATH}/${encodeURIComponent(id)}/${action}`;
