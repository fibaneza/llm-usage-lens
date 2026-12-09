"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { TeamCreateDialog } from "./TeamCreateDialog";
import { withRefreshRound } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// The one client part of the Team list (Design System - "List, then the team",
// D-TM4): New team opens the created team's page.
export function TeamCreateTrigger() {
  const router = useRouter();
  const queryClient = useQueryClient();
  return (
    <TeamCreateDialog
      onCreated={(created) => {
        void withRefreshRound(() =>
          queryClient.invalidateQueries({ queryKey: queryKeys.litellm.me }),
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.access.all });
        // D-R4-5, T-TM6: the list re-reads before the new team's page opens.
        router.refresh();
        router.push(
          `/dashboard/manage/team/${encodeURIComponent(created.teamId)}`,
        );
      }}
    />
  );
}
