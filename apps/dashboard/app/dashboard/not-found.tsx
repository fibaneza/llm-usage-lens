import { trace } from "@opentelemetry/api";
import Link from "next/link";
import { SearchX } from "lucide-react";

import { EmptyState } from "@/components/display/EmptyState";
import { buttonVariants } from "@/components/ui/button";
import { scopeFor } from "@/lib/api/scoped-rollups";
import { landingPathFor } from "@/lib/nav";
import { getRequestSession } from "@/lib/request-session";

// Design System - Route-level states (unit UI1): one text for a missing page
// and for one hidden from the caller. The link goes to the caller's landing
// page; the scope is read per request (Rule 60.10).
async function landingHref(): Promise<string> {
  const session = await getRequestSession();
  if (!session) return "/dashboard";
  try {
    return landingPathFor(await scopeFor(session, []));
  } catch (error) {
    trace.getActiveSpan()?.recordException(error as Error);
    return "/dashboard";
  }
}

export default async function DashboardNotFound() {
  return (
    <EmptyState
      icon={SearchX}
      title="Page not found"
      description="This page does not exist, or you do not have access to it."
      action={
        <Link
          href={await landingHref()}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Go to Overview
        </Link>
      }
    />
  );
}
