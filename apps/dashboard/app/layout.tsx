import { trace } from "@opentelemetry/api";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { QueryProvider } from "@/components/providers/QueryProvider";
import { getRequestSession } from "@/lib/request-session";

import "./globals.css";

const spaceGrotesk = localFont({
  src: "../node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2",
  weight: "300 700",
  variable: "--font-space-grotesk",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "../node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-jetbrains-mono",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["ui-monospace", "monospace"],
});

export const metadata: Metadata = {
  title: { template: "%s · LLM Usage Lens", default: "LLM Usage Lens" },
  description: "AWS Bedrock usage and cost tracking across the organization.",
};

// Keyed by the session identity so a sign-out and a sign-in as someone else in
// the same tab get a new QueryClient (Design System - Caching Strategy, FU1-D1).
async function identityKey(): Promise<string> {
  try {
    const session = await getRequestSession();
    const user = session?.user;
    if (!user) return "anon";
    const roles = [...new Set(user.roles ?? [])].sort().join("|");
    return `${user.oid}|${roles}`;
  } catch (error) {
    trace
      .getActiveSpan()
      ?.recordException(
        error instanceof Error ? error : new Error("session read failed"),
      );
    return "anon";
  }
}

export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const key = await identityKey();
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-dvh antialiased">
        <NuqsAdapter>
          <QueryProvider key={key}>{children}</QueryProvider>
        </NuqsAdapter>
      </body>
    </html>
  );
}
