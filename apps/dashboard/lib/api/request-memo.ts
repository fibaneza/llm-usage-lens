import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

// Design System - Caching Strategy, "Server, one request": one scope per GET
// request, never shared, so authorization data is still read per request
// (Access Control - Enforcement item 4).
const scope = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function runWithRequestMemo<T>(fn: () => T): T {
  return scope.run(new Map(), fn);
}

export function inRequestMemo(): boolean {
  return scope.getStore() !== undefined;
}

// Callers share one result per key in a request: never mutate it.
export function memo<T>(key: string, read: () => Promise<T>): Promise<T> {
  const store = scope.getStore();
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
