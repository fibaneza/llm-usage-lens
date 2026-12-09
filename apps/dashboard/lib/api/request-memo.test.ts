import { describe, expect, it, vi } from "vitest";

import {
  inRequestMemo,
  memo,
  runWithRequestMemo,
} from "@/lib/api/request-memo";

// Source: implementation-phases - Performance and caching, T-PF1-1; Design
// System - Caching Strategy, "Server, one request" (an AsyncLocalStorage scope;
// never shared between requests, so authorization data is still read per
// request, Access Control - Enforcement item 4).
//
// Contract (lib/api/request-memo.ts):
//   runWithRequestMemo(fn): runs fn inside a fresh scope and returns its result.
//   memo(key, read): inside a scope, the first call for a key stores the promise
//     of read() and later calls return that same promise; outside any scope it
//     returns read() every time. A rejected promise is dropped from the scope,
//     so a later call re-reads.
//   inRequestMemo(): true inside a scope.
const counted = <T>(value: T) => vi.fn(async () => value);

describe("request memo (T-PF1-1)", () => {
  it("runs a read once per key inside a scope, concurrent or sequential", async () => {
    const read = counted("a");
    const out = await runWithRequestMemo(async () => {
      const [x, y] = await Promise.all([memo("k", read), memo("k", read)]);
      return [x, y, await memo("k", read)];
    });
    expect(out).toEqual(["a", "a", "a"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps keys apart", async () => {
    const a = counted("a");
    const b = counted("b");
    const out = await runWithRequestMemo(async () => [
      await memo("a", a),
      await memo("b", b),
    ]);
    expect(out).toEqual(["a", "b"]);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("reads every time outside a scope", async () => {
    const read = counted(1);
    await memo("k", read);
    await memo("k", read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(inRequestMemo()).toBe(false);
  });

  it("two scopes never share an entry, even run concurrently", async () => {
    const read = counted("v");
    await Promise.all([
      runWithRequestMemo(() => memo("k", read)),
      runWithRequestMemo(() => memo("k", read)),
    ]);
    await runWithRequestMemo(() => memo("k", read));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("an entry follows awaited continuations but is gone after the scope ends", async () => {
    const read = counted("v");
    await runWithRequestMemo(async () => {
      expect(inRequestMemo()).toBe(true);
      await memo("k", read);
      await new Promise((r) => setImmediate(r));
      await memo("k", read);
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(inRequestMemo()).toBe(false);
  });

  it("a rejected read is not kept: the retry reads again", async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue("ok");
    const out = await runWithRequestMemo(async () => {
      await expect(memo("k", read)).rejects.toThrow("boom");
      return memo("k", read);
    });
    expect(out).toBe("ok");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("concurrent callers of a rejecting read all see the rejection, then a retry re-reads", async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue("ok");
    await runWithRequestMemo(async () => {
      const both = await Promise.allSettled([memo("k", read), memo("k", read)]);
      expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
      expect(await memo("k", read)).toBe("ok");
    });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
