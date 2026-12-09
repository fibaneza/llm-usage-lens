"use client";

import {
  AccountMetaSchema,
  type UpdateAccountPatch,
} from "@llm-usage-lens/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { mutateApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Settings CRUD goes through the /api/accounts Route Handlers (Rule 60.15);
// each success invalidates the registry list.
function useInvalidateAccounts() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: queryKeys.accounts });
}

export function useUpdateAccount(accountId: string) {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: (patch: UpdateAccountPatch) =>
      mutateApi(
        `/api/accounts/${accountId}`,
        "PATCH",
        patch,
        AccountMetaSchema,
      ),
    onSuccess: invalidate,
  });
}

export function useDeactivateAccount(accountId: string) {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: () =>
      mutateApi(
        `/api/accounts/${accountId}`,
        "DELETE",
        undefined,
        AccountMetaSchema,
      ),
    onSuccess: invalidate,
  });
}
