import {
  RejectKeyRequestInputSchema,
  RejectKeyRequestResponseSchema,
} from "@llm-usage-lens/shared";

import { accessErrorResponse, auditContext } from "@/lib/api/access-route";
import { matrixWrite } from "@/lib/api/matrix-route";
import { jsonData } from "@/lib/api/respond";
import {
  rejectKeyRequest,
  toKeyRequestViews,
} from "@/lib/data/litellm/key-requests";
import { createNotifications } from "@/lib/data/notifications";

import { loadDecidable, parseOptionalBody } from "../../decision";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4:
// reject takes an optional reason (plain text, at most 280 characters, never
// copied into a notification; Access Control BR7) and the requester is
// notified.

export const dynamic = "force-dynamic";

const PATTERN = "/api/litellm/key-requests/[id]/reject";
const ACTION = "litellm.keyrequest.reject";

export const POST = matrixWrite(
  { operation: "member", action: ACTION, pattern: PATTERN },
  async (args) => {
    let reason: string | undefined;
    const decidable = await loadDecidable(args, {
      toggle: "rejectKeyRequest",
      denied: { action: ACTION, pattern: PATTERN },
      parse: async () => {
        reason = (
          await parseOptionalBody(args.request, RejectKeyRequestInputSchema)
        ).reason;
      },
    });
    if (decidable instanceof Response) return decidable;
    const { request } = decidable;

    const ctx = auditContext(args.session);
    const rejected = await rejectKeyRequest(
      request,
      args.actor.oid,
      reason,
      ctx,
    );
    if (!rejected.ok) return accessErrorResponse(rejected.code);
    await createNotifications(
      [
        {
          recipientOid: request.requesterOid,
          kind: "key-request.rejected",
          requestId: request.requestId,
          teamId: request.teamId,
        },
      ],
      ctx.now,
    );
    const [view] = await toKeyRequestViews([rejected.value]);
    return jsonData(RejectKeyRequestResponseSchema.parse({ request: view }));
  },
);
