import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

// Design System - Caching Strategy, "Server, one request": one scope per GET
// request, never shared, so authorization data is still read per request
// (Access Control - Enforcement item 4).
type Scope = { memo: Map<string, Promise<unknown>>; bypassCache: boolean };
const scope = new AsyncLocalStorage<Scope>();

// `bypassCache`: the GET carried `Cache-Control: no-cache`; the LiteLLM read
// cache then fetches and replaces (PERF-3, LiteLLM spec - Server read cache).
export function runWithRequestMemo<T>(
  fn: () => T,
  options: { bypassCache?: boolean } = {},
): T {
  return scope.run(
    { memo: new Map(), bypassCache: options.bypassCache === true },
    fn,
  );
}

export function bypassCacheRequested(): boolean {
  return scope.getStore()?.bypassCache === true;
}

export function inRequestMemo(): boolean {
  return scope.getStore() !== undefined;
}

// Callers share one result per key in a request: never mutate it.
export function memo<T>(key: string, read: () => Promise<T>): Promise<T> {
  const store = scope.getStore()?.memo;
  if (!store) return read();
  const hit = store.get(key);
  if (hit) return hit as Promise<T>;
  const pending = read();
  store.set(key, pending);
  pending.catch(() => {
    if (store.get(key) === pending) store.delete(key);
  });
  return pending;
}
