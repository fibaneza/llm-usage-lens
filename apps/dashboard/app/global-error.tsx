"use client";

import "./globals.css";

// Design System - Route-level states (unit UI1): replaces the root layout when
// it fails, so it brings its own html and body and uses no provider or font.
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-8 text-center">
          <h1 className="text-foreground text-lg font-semibold">
            Something went wrong
          </h1>
          <p className="text-muted-foreground">The page could not be loaded.</p>
          <button
            type="button"
            onClick={reset}
            className="bg-primary text-primary-foreground ring-focus-ring rounded-control max-md:min-h-touch h-8 px-3 text-sm font-medium outline-none focus-visible:ring-2"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
