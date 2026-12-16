import { auditContext } from "@/lib/api/access-route";
import { toCsv, type CsvColumn } from "@/lib/csv";
import { withRoute } from "@/lib/api/respond";
import { exportAccessReview } from "@/lib/data/access/access-review";
import type {
  AccessReviewRow,
  PendingLiteLLMLinkReviewRow,
} from "@/lib/data/access/access-review";

// Source: docs/specs/2026-11-10-access-control.md - "Access review" (CSV
// columns, "The export is audited"), "API routes (additions)" (/api/access-review
// GET internal-admin or internal-auditor), "Enforcement" item 4 (no-store).
type ReviewCsvRow = {
  oid: string;
  email: string;
  displayName: string;
  authMethod: string;
  globalRoles: string;
  team: string;
  adminScopes: string;
  lastSignInAt: string;
  aliases: string;
  litellmLink: string;
  flags: string;
};

const COLUMNS: CsvColumn<ReviewCsvRow>[] = [
  "oid",
  "email",
  "displayName",
  "authMethod",
  "globalRoles",
  "team",
  "adminScopes",
  "lastSignInAt",
  "aliases",
  "litellmLink",
  "flags",
].map((header) => ({
  header,
  value: (row) => row[header as keyof ReviewCsvRow],
}));

function identityCells(row: AccessReviewRow): ReviewCsvRow {
  return {
    oid: row.oid,
    email: row.email,
    displayName: row.displayName,
    authMethod: row.authMethod,
    globalRoles: row.roles.map((r) => `${r.role} (${r.source})`).join("; "),
    team: row.team ? `${row.team.teamId} (${row.team.source})` : "",
    adminScopes: row.adminScopes
      .map((s) => `${s.scopeType}:${s.scopeId} (${s.source})`)
      .join("; "),
    lastSignInAt: row.lastSignInAt ?? "",
    aliases: row.aliases.join("; "),
    litellmLink: row.litellmUserId ?? "",
    flags: row.flags.join("; "),
  };
}

// A pending LiteLLM link has no identity yet: its own row, the key in the
// email column, the LiteLLM user id in litellmLink (SV-D1).
function pendingCells(row: PendingLiteLLMLinkReviewRow): ReviewCsvRow {
  return {
    oid: "",
    email: row.key,
    displayName: "",
    authMethod: "",
    globalRoles: "",
    team: "",
    adminScopes: "",
    lastSignInAt: "",
    aliases: "",
    litellmLink: row.litellmUserId,
    flags: row.flags.join("; "),
  };
}

export const GET = withRoute(
  async (_request, _ctx, session) => {
    const ctx = auditContext(session);
    const { date, rows, pendingLiteLLMLinks } = await exportAccessReview(ctx);
    const csv = toCsv(COLUMNS, [
      ...rows.map(identityCells),
      ...pendingLiteLLMLinks.map(pendingCells),
    ]);
    return new Response(`${csv}\r\n`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="access-review-${date}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  },
  { requireAdminOrAuditor: true },
);
