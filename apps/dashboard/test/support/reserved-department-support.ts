// Test-only helper for unit DP1 (not imported by production code). Rule 60.22:
// the records are written through the real data layer on DynamoDB Local.
//
// A "reserved" department id is one that an admin scope, a pending
// department-scope invite, a visibility entry or a group mapping names while
// no account and no created team is in the department (Data Model - Departments,
// DP-D3; Access Control - T-DP-T1, T-DP7).
import { createGroupMapping } from "@/lib/data/access/group-mappings";
import { grantAdminScope } from "@/lib/data/access/admin-scopes";
import { createPendingItem } from "@/lib/data/access/pending";
import { putDepartmentVisibility } from "@/lib/data/access/visibility";
import { ctxAt, ok } from "@/test/support/access-test-support";

export type ReservedSource =
  | "adminScope"
  | "pendingInvite"
  | "visibility"
  | "groupMapping";

// Stamped on a day that is never "today" (the audit-count helpers of the route
// suites read today's records only).
const SEED_NOW = new Date("2026-01-02T03:04:05.000Z");
let count = 0;
const ctx = () => ctxAt(SEED_NOW, `req-reserved-${++count}`);

export async function reserveDepartmentId(
  source: ReservedSource,
  departmentId: string,
  holderOid = "00000000-0000-4000-8000-000000000199",
): Promise<void> {
  switch (source) {
    case "adminScope":
      ok(
        await grantAdminScope(
          { oid: holderOid, scopeType: "department", scopeId: departmentId },
          ctx(),
        ),
      );
      return;
    case "pendingInvite":
      ok(
        await createPendingItem(
          {
            kind: "adminScope",
            emailOrUpn: `invited-${departmentId}@company.com`,
            scopeType: "department",
            scopeId: departmentId,
          },
          ctx(),
        ),
      );
      return;
    case "visibility":
      ok(
        await putDepartmentVisibility(
          {
            departmentId,
            departmentLevel: "visible",
            maxUserLevel: "all",
            version: null,
          },
          ctx(),
        ),
      );
      return;
    case "groupMapping":
      ok(
        await createGroupMapping(
          {
            groupId: `group-${departmentId}`,
            target: { type: "department", id: departmentId },
            scopedRole: "internal-team-admin",
          },
          ctx(),
        ),
      );
      return;
  }
}
