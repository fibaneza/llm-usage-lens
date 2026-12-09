"use client";

import { KeyRevealResponseSchema } from "@llm-usage-lens/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatSydneyDate, formatSydneyTime } from "@/lib/sydney-time";
import {
  ApiRequestError,
  mutateApi,
  withRefreshRound,
} from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

import { ShownOnceKeyDialog } from "../team/shown-once-key-dialog";
import { WriteError } from "../team/write-parts";
import { requestedLimits } from "./key-request-text";
import { RequestKeyForm } from "./RequestKeyForm";
import {
  requestActionPath,
  useMyKeyRequests,
  useRefreshKeyRequests,
} from "./use-key-requests";

const STATE_LABEL = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
  revealing: "Revealed",
  revealed: "Revealed",
} as const;

// Source: LiteLLM spec -- "Key requests (L7)" flows 1, 5 and 9. This component
// stays mounted whatever the list holds, so the one-time key dialog (state
// here, never in a row) survives every list refresh. The value is in this
// state only while the dialog is open (LT9, LT39); it is never put in the
// query cache.
export function MyKeyRequests({
  teams,
  canRequest,
  canReveal,
}: {
  teams: ReadonlyArray<{ teamId: string; teamName: string }>;
  canRequest: boolean;
  canReveal: boolean;
}) {
  const list = useMyKeyRequests();
  const refresh = useRefreshKeyRequests();
  const client = useQueryClient();
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealedIds, setRevealedIds] = useState<readonly string[]>([]);
  // A second reveal of the same request would be a 409: one attempt in flight,
  // and none for a request this view already revealed.
  const inFlight = useRef(false);
  const revealed = useRef(new Set<string>());

  const items = list.data?.status === "ok" ? list.data.data.items : [];

  async function reveal(id: string) {
    if (inFlight.current || revealed.current.has(id)) return;
    inFlight.current = true;
    setRevealingId(id);
    setError(null);
    try {
      const data = await mutateApi(
        requestActionPath(id, "reveal"),
        "POST",
        undefined,
        KeyRevealResponseSchema,
      );
      revealed.current.add(id);
      setRevealedIds([...revealed.current]);
      setShownKey(data.key);
    } catch (caught) {
      setError(
        caught instanceof ApiRequestError
          ? caught.message
          : "The key could not be created. Try again.",
      );
    } finally {
      inFlight.current = false;
      setRevealingId(null);
      void refresh();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {canRequest ? (
        <div>
          <RequestKeyForm teams={teams} onCreated={() => void refresh()} />
        </div>
      ) : null}
      <WriteError message={error} />
      {shownKey !== null ? (
        <ShownOnceKeyDialog
          value={shownKey}
          onClose={() => {
            setShownKey(null);
            void withRefreshRound(() =>
              client.invalidateQueries({ queryKey: queryKeys.litellm.me }),
            );
          }}
        />
      ) : null}
      {items.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Your key requests</h3>
          <ul role="list" className="space-y-3">
            {items.map((r) => (
              <li
                key={r.id}
                className="bg-card text-card-foreground rounded-card space-y-2 border p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="font-medium break-words">
                    {r.alias ?? "Key request"}
                  </span>
                  <Badge variant="outline">{STATE_LABEL[r.status]}</Badge>
                </div>
                <p className="text-muted-foreground text-sm break-words">
                  {`${r.teamName ?? r.teamId} · ${r.models.join(", ")}`}
                </p>
                <p className="text-muted-foreground text-sm">
                  {`${requestedLimits(r).join(" · ")} · requested ${formatSydneyDate(r.createdAt)}`}
                </p>
                {r.reason !== null ? (
                  <p className="max-w-[72ch] text-sm whitespace-pre-wrap">
                    {r.reason}
                  </p>
                ) : null}
                {r.rejectReason !== null ? (
                  <p className="max-w-[72ch] text-sm whitespace-pre-wrap">
                    {`Reason: ${r.rejectReason}`}
                  </p>
                ) : null}
                {r.status === "approved" && r.revealExpiresAt !== null ? (
                  <p className="text-muted-foreground text-sm">
                    {`Create the key by ${formatSydneyTime(r.revealExpiresAt)}`}
                  </p>
                ) : null}
                {r.status === "approved" &&
                canReveal &&
                !revealedIds.includes(r.id) ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={revealingId !== null}
                    onClick={() => void reveal(r.id)}
                  >
                    Create and reveal once
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
