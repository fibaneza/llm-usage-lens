import { ApproveKeyRequestResponseSchema } from "@llm-usage-lens/shared";

import { accessErrorResponse, auditContext } from "@/lib/api/access-route";
import { matrixWrite } from "@/lib/api/matrix-route";
import { jsonData } from "@/lib/api/respond";
import {
  approveKeyRequest,
  toKeyRequestViews,
} from "@/lib/data/litellm/key-requests";
import { createNotifications } from "@/lib/data/notifications";

import { loadDecidable } from "../../decision";

// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4:
// approve is one conditional write pending -> approved; it makes no LiteLLM
// call and its response carries no key (LT39); the requester is notified.

export const dynamic = "force-dynamic";

const PATTERN = "/api/litellm/key-requests/[id]/approve";
const ACTION = "litellm.keyrequest.approve";

export const POST = matrixWrite(
  { operation: "member", action: ACTION, pattern: PATTERN },
  async (args) => {
    const decidable = await loadDecidable(args, {
      toggle: "approveKeyRequest",
      denied: { action: ACTION, pattern: PATTERN },
    });
    if (decidable instanceof Response) return decidable;
    const { request } = decidable;

    const ctx = auditContext(args.session);
    const approved = await approveKeyRequest(request, args.actor.oid, ctx);
    if (!approved.ok) return accessErrorResponse(approved.code);
    await createNotifications(
      [
        {
          recipientOid: request.requesterOid,
          kind: "key-request.approved",
          requestId: request.requestId,
          teamId: request.teamId,
        },
      ],
      ctx.now,
    );
    const [view] = await toKeyRequestViews([approved.value]);
    return jsonData(ApproveKeyRequestResponseSchema.parse({ request: view }));
  },
);
