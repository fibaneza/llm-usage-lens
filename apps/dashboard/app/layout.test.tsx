import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QueryProvider } from "@/components/providers/QueryProvider";

import RootLayout, { metadata } from "./layout";

// Source: docs/specs/2026-05-15-design-system.md - Caching Strategy, FU1-D1
// (T-FU1-1; Access Control - Enforcement, threat of cross-user data): the
// root layout keys the QueryProvider by the session oid plus the session's
// global roles, sorted and de-duplicated ("oid|internal-admin"; "anon" with no
// session, or when auth() throws), so a sign-out and a sign-in as another
// person, or as the same person under another role, in the same tab get a new
// QueryClient and never see answers read under the previous role.
vi.mock("next/font/local", () => ({
  default: () => ({ variable: "font-var", className: "font-cls" }),
}));
vi.mock("nuqs/adapters/next/app", () => ({
  NuqsAdapter: ({ children }: { children: ReactNode }) => children,
}));
const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock() }));
const recordException = vi.fn();
vi.mock("@opentelemetry/api", () => ({
  trace: { getActiveSpan: () => ({ recordException }) },
}));

function findProvider(node: ReactNode): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === QueryProvider) return node;
  const children = (node.props as { children?: ReactNode }).children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const hit = findProvider(child as ReactNode);
    if (hit) return hit;
  }
  return null;
}

async function keyFor(): Promise<string | null> {
  const tree = await RootLayout({ children: <p>page</p> });
  return findProvider(tree)?.key ?? null;
}

beforeEach(() => {
  authMock.mockReset();
  recordException.mockReset();
});

describe("RootLayout keys the QueryProvider by identity (T-FU1-1, FU1-D1)", () => {
  it("uses the session oid plus its global roles", async () => {
    authMock.mockResolvedValue({
      user: { oid: "oid-a", roles: ["internal-admin"] },
    });
    expect(await keyFor()).toBe("oid-a|internal-admin");
  });

  it("the same oid under different roles gets different keys (FU1-D1)", async () => {
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-a", roles: ["internal-admin"] },
    });
    const admin = await keyFor();
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-a", roles: ["internal-auditor"] },
    });
    const auditor = await keyFor();
    expect(admin).not.toBe(auditor);
  });

  it("the same roles in another order, or repeated, give the same key (FU1-D1)", async () => {
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-a", roles: ["internal-admin", "internal-auditor"] },
    });
    const first = await keyFor();
    authMock.mockResolvedValueOnce({
      user: {
        oid: "oid-a",
        roles: ["internal-auditor", "internal-admin", "internal-auditor"],
      },
    });
    const second = await keyFor();
    expect(first).toBe(second);
    expect(first).toBe("oid-a|internal-admin|internal-auditor");
  });

  it("no roles still differs from another role set of the same oid (FU1-D1)", async () => {
    authMock.mockResolvedValueOnce({ user: { oid: "oid-a" } });
    const none = await keyFor();
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-a", roles: ["internal-admin"] },
    });
    const admin = await keyFor();
    expect(none).not.toBeNull();
    expect(none).not.toBe(admin);
  });

  it("two different people get two different keys", async () => {
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-a", roles: ["internal-admin"] },
    });
    const a = await keyFor();
    authMock.mockResolvedValueOnce({
      user: { oid: "oid-b", roles: ["internal-admin"] },
    });
    const b = await keyFor();
    expect(a).not.toBe(b);
  });

  it("uses 'anon' with no session (signed out)", async () => {
    authMock.mockResolvedValue(null);
    expect(await keyFor()).toBe("anon");
  });

  it("uses 'anon' and records the error when auth() throws", async () => {
    authMock.mockRejectedValue(new Error("jwt decode failed"));
    expect(await keyFor()).toBe("anon");
    expect(recordException).toHaveBeenCalledTimes(1);
  });
});

// T-UI1-4 (Design System - Route-level states, unit UI1; WCAG 2.4.2): pages set
// a short title; the root layout adds the app name through a template.
describe("root metadata (T-UI1-4)", () => {
  it("has the title template and default", () => {
    expect(metadata.title).toEqual({
      template: "%s · LLM Usage Lens",
      default: "LLM Usage Lens",
    });
  });
});
