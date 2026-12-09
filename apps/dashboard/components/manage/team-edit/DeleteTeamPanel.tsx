"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { z } from "zod";

import { accessErrorMessage } from "@/components/settings/access/access-error-message";
import { FormError } from "@/components/settings/access/form-controls";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  ApiRequestError,
  mutateApi,
  withRefreshRound,
} from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

export type DeleteTeamTarget = {
  teamId: string;
  name: string;
  version: number;
};

// Design System - Team page, round 4, Delete team (unit TD1); Access Control -
// Delete a created team (T-TD4). The page decides who gets the panel; the route
// refuses everyone else with 403. A team that is not empty is listed, not
// deleted: the confirm button goes away and the server's message says what is
// left.
export function DeleteTeamPanel({ team }: { team: DeleteTeamTarget }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notEmpty, setNotEmpty] = useState(false);

  const remove = useMutation({
    mutationFn: () =>
      mutateApi(
        `/api/teams/${encodeURIComponent(team.teamId)}`,
        "DELETE",
        { version: team.version },
        z.unknown(),
      ),
  });

  const confirm = async () => {
    setFailure(null);
    try {
      await remove.mutateAsync();
    } catch (error) {
      const notEmpty =
        error instanceof ApiRequestError && error.code === "TEAM_NOT_EMPTY";
      setFailure(
        notEmpty
          ? `Empty the team first: ${accessErrorMessage(error)}`
          : accessErrorMessage(error),
      );
      setNotEmpty(notEmpty);
      return;
    }
    setOpen(false);
    void queryClient.invalidateQueries({ queryKey: queryKeys.access.all });
    void withRefreshRound(() =>
      queryClient.invalidateQueries({ queryKey: queryKeys.litellm.me }),
    );
    router.refresh();
    router.push("/dashboard/manage/team");
  };

  return (
    <div className="grid max-w-[72ch] gap-3">
      <p className="text-muted-foreground text-sm">
        Deleting a team cannot be undone. A team with members, invites, team
        admins or a LiteLLM link must be emptied first.
      </p>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setFailure(null);
            setNotEmpty(false);
          }
        }}
      >
        <div>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 aria-hidden="true" />
              Delete team
            </Button>
          </AlertDialogTrigger>
        </div>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete team</AlertDialogTitle>
            <AlertDialogDescription>
              {`Delete ${team.name}? This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure ? <FormError>{failure}</FormError> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {notEmpty ? null : (
              <Button
                type="button"
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => void confirm()}
              >
                Delete team
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
