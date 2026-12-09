import { ApiErrorBodySchema } from "@llm-usage-lens/shared";
import { z } from "zod";

import { withBasePath } from "@/lib/base-path";

// Source: docs/specs/2026-05-15-data-model.md — "API Routes"; Rule 20.11
// (response shape validated on both ends).

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function parseApiResponse<S extends z.ZodType>(
  res: Response,
  dataSchema: S,
): Promise<z.output<S>> {
  const body: unknown = await res.json();
  const errorBody = ApiErrorBodySchema.safeParse(body);
  if (errorBody.success) {
    throw new ApiRequestError(
      res.status,
      errorBody.data.error.code,
      errorBody.data.error.message,
    );
  }
  const success = z.object({ data: dataSchema }).parse(body) as {
    data: z.output<S>;
  };
  return success.data;
}

// The refresh round (RefreshButton; Design System - Caching Strategy, Refresh):
// while it is open, a GET of a LiteLLM route carries `Cache-Control: no-cache`
// so the server read cache is bypassed (PERF-3). Only the refresh round and the
// refetch after a LiteLLM write send it; a counter keeps overlapping rounds
// from closing each other.
let openRounds = 0;
const LITELLM_API_PREFIX = "/api/litellm";

export async function withRefreshRound<T>(run: () => Promise<T>): Promise<T> {
  openRounds += 1;
  try {
    return await run();
  } finally {
    openRounds -= 1;
  }
}

export async function fetchApi<S extends z.ZodType>(
  path: string,
  dataSchema: S,
  init?: { headers?: Record<string, string> },
): Promise<z.output<S>> {
  const request =
    openRounds > 0 && path.startsWith(LITELLM_API_PREFIX)
      ? { headers: { ...init?.headers, "Cache-Control": "no-cache" } }
      : init?.headers
        ? init
        : undefined;
  return parseApiResponse(await fetch(withBasePath(path), request), dataSchema);
}

export async function mutateApi<S extends z.ZodType>(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body: unknown,
  dataSchema: S,
): Promise<z.output<S>> {
  const res = await fetch(withBasePath(path), {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  return parseApiResponse(res, dataSchema);
}
