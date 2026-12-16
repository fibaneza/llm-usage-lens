import Link from "next/link";

// Design System - Route-level states (unit UI1): outside /dashboard, same text,
// no shell.
export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-8 text-center">
      <h1 className="text-foreground text-lg font-semibold">Page not found</h1>
      <p className="text-muted-foreground text-cell max-w-[72ch]">
        This page does not exist, or you do not have access to it.
      </p>
      <Link
        href="/"
        className="bg-primary text-primary-foreground ring-focus-ring rounded-control max-md:min-h-touch h-8 px-3 text-sm leading-8 font-medium outline-none focus-visible:ring-2 max-md:leading-[2.75rem]"
      >
        Go to Overview
      </Link>
    </main>
  );
}
