import { isValidElement } from "react";
import type { ReactElement } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CALLERS, seedOrg, signInAs } from "@/test/fixtures/scope-fixtures";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { loadOverview } from "@/lib/api/overview-loader";

import { OverviewPrefetch } from "./overview-prefetch";
import OverviewPage from "./page";

// Source: Access Control - Navigation and landing by role (Usage is
// organisation-level; landing: global -> Cost overview, lead and user -> My
// usage); Design System - Navigation (Sidebar) (a hidden item's route returns
// the same 404 as a missing page); slice B1 brief B1-1 (Usage visibility =
// scope.global, read from the stored scope, not the role claim), B1-3
// (`/dashboard` is the sign-in callback target: a non-global caller is
// redirected to /dashboard/me and the Overview content is never rendered;
// ?view=overview is removed and has no effect). Real policy inputs from
// DynamoDB Local (test/fixtures/scope-fixtures.ts org); only `@/auth` and the Next
// redirect are stubbed.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
// T-PF4-2: a spy over the real loader, to see whether a prefetch happened.
vi.mock("@/lib/api/overview-loader", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/overview-loader")>();
  return { loadOverview: vi.fn(actual.loadOverview) };
});
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

beforeAll(ensureTestTable);
beforeEach(async () => {
  const { resetFakeCache } = await import("@/test/fakes/next-cache-fake");
  resetFakeCache();
  await clearTable();
  await seedOrg();
});

type Outcome = { redirectedTo: string } | { rendered: true };

// The page ignores the query after B1-3, so it may declare no props; the cast
// keeps these calls compiling either way while still sending the query.
const page = OverviewPage as unknown as (props: {
  searchParams: Promise<Record<string, string>>;
}) => Promise<unknown>;

function findPrefetch(
  node: unknown,
): ReactElement<Parameters<typeof OverviewPrefetch>[0]> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findPrefetch(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === OverviewPrefetch) {
    return node as ReactElement<Parameters<typeof OverviewPrefetch>[0]>;
  }
  return findPrefetch((node.props as { children?: unknown }).children);
}

async function visit(search: Record<string, string> = {}): Promise<Outcome> {
  try {
    const tree = await page({ searchParams: Promise.resolve(search) });
    // Rule 60.12: the prefetch runs in the async OverviewPrefetch inside the
    // page's Suspense; await it as React's server renderer would.
    const prefetch = findPrefetch(tree);
    if (prefetch) await OverviewPrefetch(prefetch.props);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("NEXT_REDIRECT:")) {
      return { redirectedTo: message.slice("NEXT_REDIRECT:".length) };
    }
    throw error;
  }
  return { rendered: true };
}

const GLOBAL = ["admin", "orgAdmin", "auditor"] as const;
const NON_GLOBAL = [
  "viewerNone",
  "memberA",
  "memberB",
  "teamAdminA",
  "deptAdminEng",
] as const;

describe("/dashboard (sign-in callback target; B1-3)", () => {
  it.each(GLOBAL)(
    "renders the Overview for global reader %s, no redirect",
    async (name) => {
      signInAs(name);
      expect(await visit()).toEqual({ rendered: true });
    },
  );

  it.each(NON_GLOBAL)(
    "redirects %s to /dashboard/me and never renders the Overview",
    async (name) => {
      signInAs(name);
      expect(await visit()).toEqual({ redirectedTo: "/dashboard/me" });
    },
  );

  // B1-3: ?view=overview is gone; it opts nobody out and changes nothing.
  it.each(NON_GLOBAL)(
    "?view=overview does not let %s see the Overview (still redirected)",
    async (name) => {
      signInAs(name);
      expect(await visit({ view: "overview" })).toEqual({
        redirectedTo: "/dashboard/me",
      });
    },
  );

  it("?view=overview has no effect for a global reader", async () => {
    signInAs("orgAdmin");
    expect(await visit({ view: "overview" })).toEqual({ rendered: true });
  });

  it("a date range alone does not let a non-global caller in", async () => {
    signInAs("memberA");
    expect(
      await visit({ dateFrom: "2026-01-01", dateTo: "2026-01-31" }),
    ).toEqual({ redirectedTo: "/dashboard/me" });
  });

  it("sends an unauthenticated caller to sign in, never to a data page", async () => {
    signInAs(null);
    expect(await visit()).toEqual({ redirectedTo: "/sign-in" });
  });

  it("uses the stored scope, not the role claim (a viewer-claim lead is still redirected)", async () => {
    expect(CALLERS.teamAdminA.roles).toEqual(["internal-viewer"]);
    signInAs("teamAdminA");
    expect(await visit()).toEqual({ redirectedTo: "/dashboard/me" });
  });
});

// Source: implementation-phases - T-PF4-2 (SEC), Access Control - Enforcement,
// Rule 60.10: the prefetch runs only after the same session and scope checks as
// the page, so an unauthenticated or non-global caller triggers no read and
// leaks no data.
describe("Overview server prefetch gate (T-PF4-2, SEC)", () => {
  beforeEach(() => {
    vi.mocked(loadOverview).mockClear();
  });

  it("T-PF4-2: an unauthenticated caller is redirected and nothing is loaded", async () => {
    signInAs(null);

    expect(await visit()).toEqual({ redirectedTo: "/sign-in" });
    expect(loadOverview).not.toHaveBeenCalled();
  });

  it.each(NON_GLOBAL)(
    "T-PF4-2: %s is redirected and nothing is loaded",
    async (name) => {
      signInAs(name);

      await visit({ dateFrom: "2026-10-01", dateTo: "2026-10-03" });

      expect(loadOverview).not.toHaveBeenCalled();
    },
  );

  it("T-PF4-1: a global reader's prefetch loads the URL range with the caller's session", async () => {
    signInAs("admin");

    await visit({ dateFrom: "2026-10-01", dateTo: "2026-10-03" });

    const calls = vi.mocked(loadOverview).mock.calls.map((c) => c[0]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map((c) => c.range)).toContainEqual({
      dateFrom: "2026-10-01",
      dateTo: "2026-10-03",
    });
    expect(calls.every((c) => c.session.user?.oid === CALLERS.admin.oid)).toBe(
      true,
    );
  });
});
