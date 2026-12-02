import {
  jsonError,
  recordDeniedWrite,
  withRoute,
  type RouteOptions,
} from "@/lib/api/respond";
import { listTeamDirectory } from "@/lib/api/team-directory";
import { resolveScope } from "@/lib/auth/policy";
import {
  buildStatement,
  recordStatementDownload,
  statementCsv,
} from "@/lib/data/finance-statement";
import { authorizationFor } from "@/lib/litellm/route-guard";
import { managementAccessFor } from "@/lib/manage-access";
import { teamInScope } from "@/lib/manage/team-scope";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)": Route
// (text/csv attachment, private no-store, month is a UTC calendar month, not
// in the future and not older than 12 months, else 400), Who (internal-admin,
// internal-auditor, internal-org-admin: the whole statement; a lead: its teams
// with the LiteLLM columns only, Q-R6-3; everyone else 403), Audit (one
// finance.statement.download record per download, one denied record per
// refusal); threats LT45 (scope filter after the cached reads, Rule 60.10),
// LT47; tests T-L8-1, T-L8-3, T-L8-6. Rule 10.3: session and role before
// parsing.

export const dynamic = "force-dynamic";

const ACTION = "finance.statement.download";
const PATTERN = "/api/finance/statement";
const RETENTION_MONTHS = 12;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const NO_STORE = "private, no-store";

const denied: NonNullable<RouteOptions["denied"]> = {
  action: ACTION,
  pattern: PATTERN,
};

const monthIndex = (year: number, month: number): number =>
  year * 12 + (month - 1);

// A UTC calendar month from the current one back RETENTION_MONTHS.
function isAllowedMonth(value: string | null, now: Date): value is string {
  if (value === null || !MONTH_PATTERN.test(value)) return false;
  const [year, month] = value.split("-").map(Number) as [number, number];
  const current = monthIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  const asked = monthIndex(year, month);
  return asked <= current && asked >= current - RETENTION_MONTHS;
}

export const GET = withRoute(
  async (request, _ctx, session) => {
    const actor = session.user.oid;
    const month = new URL(request.url).searchParams.get("month");
    if (!isAllowedMonth(month, new Date())) {
      await recordDeniedWrite(request, actor, denied, "BAD_REQUEST");
      return jsonError(400, "BAD_REQUEST", "month must be a recent YYYY-MM");
    }

    // permit() above only answers the role gate with a boolean, so the scope
    // input is loaded again here. Authorization is read per request (Rule
    // 60.10); the scope filters the
    // rows after the cached reads, never before them.
    const input = await authorizationFor(session);
    const scope = resolveScope({
      ...input,
      session,
      adminScopes: input.adminScopes ?? [],
    });
    const directory = await listTeamDirectory();
    const teams = directory
      .filter((t) => teamInScope(scope, scope.global, t))
      .sort(
        (a, b) =>
          a.teamName.localeCompare(b.teamName) ||
          a.teamId.localeCompare(b.teamId),
      );

    const rows = await buildStatement({
      month,
      teams,
      caller: scope.global ? "organisation" : "lead",
    });
    const csv = statementCsv(rows);
    await recordStatementDownload(
      actor,
      month,
      scope.global ? "organisation" : teams.map((t) => t.teamId),
      rows.length,
    );
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="finance-statement-${month}.csv"`,
        "Cache-Control": NO_STORE,
      },
    });
  },
  {
    // Role check right after the session, before the month is parsed: the
    // global readers and the leads (Management -> Team access).
    permit: async (_request, session) =>
      (await managementAccessFor(session)).team,
    denied,
  },
);
