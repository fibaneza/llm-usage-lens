import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: () => auth() }));

import { memo } from "@/lib/api/request-memo";
import { jsonData, withRoute } from "@/lib/api/respond";

// Source: implementation-phases - Performance and caching, T-PF1-1; Design
// System - Caching Strategy, "Server, one request" (the scope is opened by
// withRoute for GET only; a write, a script or any other caller reads every
// time, and requests never share).
const ctx = { params: Promise.resolve({}) };
const read = vi.fn(async () => "v");
const twice = withRoute(async () => {
  await memo("k", read);
  await memo("k", read);
  return jsonData({ ok: true });
});

beforeEach(() => {
  read.mockClear();
  auth.mockReset();
  auth.mockResolvedValue({ user: { oid: "oid-test", name: "t" } });
});

describe("withRoute request memo (T-PF1-1)", () => {
  it("a GET handler's repeated memoised read runs once", async () => {
    const res = await twice(new Request("http://localhost/api/x"), ctx);
    expect(res.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("two separate GETs never share an entry", async () => {
    await twice(new Request("http://localhost/api/x"), ctx);
    await twice(new Request("http://localhost/api/x"), ctx);
    await Promise.all([
      twice(new Request("http://localhost/api/x"), ctx),
      twice(new Request("http://localhost/api/x"), ctx),
    ]);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "a %s handler opens no scope: the read runs every time",
    async (method) => {
      const res = await twice(
        new Request("http://localhost/api/x", {
          method,
          headers: { origin: "http://localhost" },
        }),
        ctx,
      );
      expect(res.status).toBe(200);
      expect(read).toHaveBeenCalledTimes(2);
    },
  );
});
