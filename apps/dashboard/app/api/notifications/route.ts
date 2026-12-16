import {
  NotificationListQuerySchema,
  NotificationListResponseSchema,
} from "@llm-usage-lens/shared";
import { runBounded } from "@llm-usage-lens/shared";
import type {
  BudgetResetRequest,
  KeyRequest,
  KeyRequestView,
  NotificationView,
} from "@llm-usage-lens/shared";

import { accessErrorResponse, cursorSecret } from "@/lib/api/access-route";
import { loadManager } from "@/lib/api/matrix-route";
import { jsonData, parseSearchParams, withRoute } from "@/lib/api/respond";
import { scopeFor } from "@/lib/api/scoped-rollups";
import { findTeamEntry } from "@/lib/api/team-directory";
import { decideWrite } from "@/lib/auth/write-policy";
import { getAllAccountsCached } from "@/lib/api/cached-reads";
import {
  getBudgetResetRequest,
  mayDecide,
  mayReadRequest,
  toRequestViews,
} from "@/lib/data/budget-reset-requests";
import {
  getKeyRequest,
  toKeyRequestViews,
} from "@/lib/data/litellm/key-requests";
import { countUnread, listNotifications } from "@/lib/data/notifications";
import { notifSk } from "@/lib/data/notifications-keys";

// Source: docs/specs/2026-05-15-data-model.md — API Routes
// (`/api/notifications`); LiteLLM spec MG-D13; Access Control BR4/BR8 (a
// notification is a pointer: the request is re-read per call and shown only
// while the caller may still read it; `canDecide` is re-checked each time).
// Authorization data is never cached (Rule 60.10); the account registry is
// account metadata and is read through the cache (SV-D3). Cache-Control is set
// by withRoute.
const READ_CONCURRENCY = 5;

export const dynamic = "force-dynamic";

export const GET = withRoute(async (request, _ctx, session) => {
  const query = parseSearchParams(request, NotificationListQuerySchema);
  const oid = session.user.oid;
  const page = await listNotifications(oid, {
    cursorSecret: cursorSecret(),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  });
  if (!page.ok) return accessErrorResponse(page.code);

  const unreadCount = await countUnread(oid);
  const notifications = page.value.items;

  const isKey = (kind: string) => kind.startsWith("key-request.");
  const requests = new Map<string, BudgetResetRequest | null>();
  await runBounded(
    [
      ...new Set(
        notifications.filter((n) => !isKey(n.kind)).map((n) => n.requestId),
      ),
    ],
    READ_CONCURRENCY,
    async (id) => {
      requests.set(id, await getBudgetResetRequest(id));
    },
  );
  const found = [...requests.values()].filter(
    (r): r is BudgetResetRequest => r !== null,
  );

  const accounts = found.length > 0 ? await getAllAccountsCached() : [];
  const teamOf = (teamId: string) => {
    const meta = accounts.find((a) => a.teamId === teamId);
    return meta
      ? { teamId: meta.teamId, departmentId: meta.departmentId }
      : null;
  };
  const scope = await scopeFor(session, [], {
    teamIds: [...new Set(found.map((r) => r.teamId))],
    departmentIds: [...new Set(found.map((r) => r.departmentId))],
  });
  const actor = await loadManager(session);

  const readable = found.filter((r) => mayReadRequest(scope, r, oid));
  const views = new Map(
    (await toRequestViews(readable, accounts)).map((v) => [v.id, v] as const),
  );

  // A key request is shown to its requester, or to a caller who may still
  // generate member keys on its team (L7 flows 3, 4; BR8 pattern).
  const keyViews = new Map<string, KeyRequestView>();
  const keyIds = [
    ...new Set(
      notifications.filter((n) => isKey(n.kind)).map((n) => n.requestId),
    ),
  ];
  const readableKeysById = new Map<string, KeyRequest>();
  await runBounded(keyIds, READ_CONCURRENCY, async (id) => {
    const req = await getKeyRequest(id);
    if (!req) return;
    if (req.requesterOid === oid) {
      readableKeysById.set(id, req);
      return;
    }
    if (!actor) return;
    const meta = await findTeamEntry(req.teamId);
    const verdict = decideWrite(actor, {
      operation: "member",
      team: meta
        ? { teamId: meta.teamId, departmentId: meta.departmentId }
        : null,
    });
    if (verdict === "allow" && meta) readableKeysById.set(id, req);
  });
  const readableKeys = keyIds.flatMap((id) => {
    const req = readableKeysById.get(id);
    return req ? [req] : [];
  });
  for (const view of await toKeyRequestViews(readableKeys)) {
    keyViews.set(view.id, view);
  }

  const items: NotificationView[] = notifications.map((n) => {
    if (isKey(n.kind)) {
      return {
        id: notifSk(n.createdAt, n.notificationId),
        kind: n.kind,
        createdAt: n.createdAt,
        read: n.readAt !== null,
        teamId: n.teamId,
        requestId: n.requestId,
        request: null,
        keyRequest: keyViews.get(n.requestId) ?? null,
        canDecide: false,
      };
    }
    const req = requests.get(n.requestId) ?? null;
    const visible = req !== null && mayReadRequest(scope, req, oid);
    const canDecide =
      visible &&
      actor !== null &&
      n.kind === "budget-reset.requested" &&
      req.status === "open" &&
      mayDecide(actor, req, teamOf(req.teamId));
    return {
      id: notifSk(n.createdAt, n.notificationId),
      kind: n.kind,
      createdAt: n.createdAt,
      read: n.readAt !== null,
      teamId: n.teamId,
      requestId: n.requestId,
      request: visible ? (views.get(req.requestId) ?? null) : null,
      keyRequest: null,
      canDecide,
    };
  });

  return jsonData(
    NotificationListResponseSchema.parse({
      items,
      unreadCount,
      ...(page.value.cursor ? { cursor: page.value.cursor } : {}),
    }),
  );
});
