import "server-only";

import { cache } from "react";

import { auth } from "@/auth";

// One session decode per request for the root and dashboard layouts. React's
// cache() memoises within a single request only, so it is not caching in the
// sense of Rule 60.10 and nothing crosses requests.
export const getRequestSession = cache(() => auth());
