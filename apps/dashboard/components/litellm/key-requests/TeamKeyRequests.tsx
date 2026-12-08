"use client";

import type { KeyRequestView } from "@llm-usage-lens/shared";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatSydneyDate } from "@/lib/sydney-time";

import { useTeamWrite } from "../team/use-team-write";
import { WriteError } from "../team/write-parts";
import { requestedLimits, requesterName } from "./key-request-text";
import { ReasonField } from "./ReasonField";
import {
  requestActionPath,
  useRefreshKeyRequests,
  useTeamKeyRequests,
} from "./use-key-requests";

type Decision = { request: KeyRequestView; kind: "approve" | "reject" };

// Source: LiteLLM spec -- "Key requests (L7)" flows 4 and 9. Renders nothing
// when the team has no open request or the read is refused or fails (the keys'
// own empty state stays the only one). The dialog state lives here, outside
// the rows, so a refetch never closes it.
export function TeamKeyRequests({
  teamId,
  ops,
}: {
  teamId: string;
  ops: ReadonlySet<string>;
}) {
  const list = useTeamKeyRequests(teamId);
  const refresh = useRefreshKeyRequests();
  const { write, error } = useTeamWrite(teamId);
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [reason, setReason] = useState("");

  const items = list.data?.status === "ok" ? list.data.data.items : [];
  if (items.length === 0 && error === null) return null;

  const canApprove =
    ops.has("approveKeyRequest") && ops.has("generateMemberKey");
  const canReject = ops.has("rejectKeyRequest") && ops.has("generateMemberKey");

  function confirm() {
    if (deciding === null) return;
    const { request, kind } = deciding;
    const trimmed = reason.trim();
    const body =
      kind === "reject"
        ? trimmed === ""
          ? {}
          : { reason: trimmed }
        : undefined;
    void write(requestActionPath(request.id, kind), "POST", body, [], {
      refetch: false,
    }).finally(() => void refresh());
  }

  return (
    <section className="flex flex-col gap-2">
      {items.length > 0 ? (
        <>
          <h3 className="text-base font-semibold">Key requests</h3>
          <ul role="list" className="space-y-3">
            {items.map((r) => (
              <li
                key={r.id}
                className="bg-card text-card-foreground rounded-card space-y-2 border p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <span className="font-medium break-words">
                    {requesterName(r)}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {formatSydneyDate(r.createdAt)}
                  </span>
                </div>
                <p className="text-sm break-words">{r.models.join(", ")}</p>
                <p className="text-muted-foreground text-sm">
                  {requestedLimits(r).join(" · ")}
                </p>
                {r.reason !== null ? (
                  <p className="max-w-[72ch] text-sm whitespace-pre-wrap">
                    {r.reason}
                  </p>
                ) : null}
                {canApprove || canReject ? (
                  <div className="flex flex-wrap gap-2">
                    {canApprove ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Approve key request from ${requesterName(r)}`}
                        onClick={() =>
                          setDeciding({ request: r, kind: "approve" })
                        }
                      >
                        Approve
                      </Button>
                    ) : null}
                    {canReject ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Reject key request from ${requesterName(r)}`}
                        onClick={() => {
                          setReason("");
                          setDeciding({ request: r, kind: "reject" });
                        }}
                      >
                        Reject
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <WriteError message={error} />
      <AlertDialog
        open={deciding !== null}
        onOpenChange={(open) => {
          if (!open) setDeciding(null);
        }}
      >
        <AlertDialogContent>
          {deciding === null ? null : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {deciding.kind === "approve"
                    ? "Approve this key request?"
                    : "Reject this key request?"}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {`${requesterName(deciding.request)} asked for a key for ${deciding.request.models.join(", ")} (${requestedLimits(deciding.request).join(" · ")}).${
                    deciding.kind === "approve"
                      ? " The key is created only when they reveal it."
                      : ""
                  }`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {deciding.kind === "reject" ? (
                <ReasonField value={reason} onChange={setReason} />
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant={
                    deciding.kind === "reject" ? "destructive" : "default"
                  }
                  onClick={confirm}
                >
                  {deciding.kind === "approve"
                    ? "Approve request"
                    : "Reject request"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
