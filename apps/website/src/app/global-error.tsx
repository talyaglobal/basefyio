"use client";

import { useEffect } from "react";
import { useSkewRecovery } from "@/lib/use-skew-recovery";
import { Button } from "@/ui/button";
import { Heading } from "@/ui/heading";
import "./globals.css";

/**
 * The root layout itself failed. A chunk of another release reloads the page once
 * before this screen is shown (docs/ops/next-skew-protection.md).
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { reloading, retry } = useSkewRecovery(error, reset);

  useEffect(() => {
    console.error("[GLOBAL_ERROR]", error);
  }, [error]);

  return (
    <html lang="en" className="bf-scope">
      <body className="min-h-screen bg-background text-foreground antialiased">
        <div
          role={reloading ? "status" : undefined}
          className="mx-auto flex min-h-screen max-w-6xl flex-col items-start justify-center gap-4 px-6"
        >
          {reloading ? (
            <p className="text-body text-muted-foreground">Updating to the latest version…</p>
          ) : (
            <>
              <Heading level={1} size="doc-h1">
                Something went wrong
              </Heading>
              <Button variant="primary" onClick={retry}>
                Try again
              </Button>
            </>
          )}
        </div>
      </body>
    </html>
  );
}
