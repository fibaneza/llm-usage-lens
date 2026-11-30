import {
  AuditViewPageSchema,
  AuditViewQuerySchema,
  DateRangeQuerySchema,
} from "@llm-usage-lens/shared";

import {
  accessErrorResponse,
  auditContext,
  cursorSecret,
} from "@/lib/api/access-route";
import {
  jsonData,
  parseInput,
  parseSearchParams,
  withRoute,
} from "@/lib/api/respond";
import { viewAuditRange } from "@/lib/data/access/audit-view";

// Source: docs/specs/2026-11-10-access-control.md - "API routes (additions)"
// (/api/audit GET internal-admin or internal-auditor, audited), "Audit log" ->
// "Range, pages and search" (T-AD1, T-AD2: a range of at most 90 days, newest
// first, 50 a page, `q` 2-100 characters; `day` superseded). Never cached:
// Enforcement item 4.
export const GET = withRoute(
  async (request, _ctx, session) => {
    const query = parseSearchParams(request, AuditViewQuerySchema);
    const ctx = auditContext(session);
    const today = ctx.now.toISOString().slice(0, 10);
    const { dateFrom, dateTo } = parseInput(
      {
        dateFrom: query.dateFrom ?? query.dateTo ?? today,
        dateTo: query.dateTo ?? query.dateFrom ?? today,
      },
      DateRangeQuerySchema,
    );
    const result = await viewAuditRange(
      {
        dateFrom,
        dateTo,
        dir: query.dir,
        ...(query.q !== undefined ? { q: query.q } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        cursorSecret: cursorSecret(),
      },
      ctx,
    );
    if (!result.ok) return accessErrorResponse(result.code);
    return jsonData(AuditViewPageSchema.parse(result.value));
  },
  { requireAdminOrAuditor: true },
);
