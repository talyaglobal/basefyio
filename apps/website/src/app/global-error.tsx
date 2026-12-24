"use client";

import { useEffect } from "react";
import { useErrorText } from "@/lib/i18n/use-error-text";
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
  const { text, lang, dir } = useErrorText();

  useEffect(() => {
    console.error("[GLOBAL_ERROR]", error);
  }, [error]);

  return (
    <html lang={lang} dir={dir} className="bf-scope" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <div
          role={reloading ? "status" : undefined}
          className="mx-auto flex min-h-screen max-w-6xl flex-col items-start justify-center gap-4 px-6"
        >
          {reloading ? (
            <p className="text-body text-muted-foreground">{text.updating}</p>
          ) : (
            <>
              <Heading level={1} size="doc-h1">
                {text.title}
              </Heading>
              <Button variant="primary" onClick={retry}>
                {text.retry}
              </Button>
            </>
          )}
        </div>
      </body>
    </html>
  );
}
