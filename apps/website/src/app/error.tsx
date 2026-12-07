"use client";

import { useEffect } from "react";
import { useSkewRecovery } from "@/lib/use-skew-recovery";

/**
 * A page that failed to render. When the cause is a chunk of another release (the site
 * was deployed while the tab was open), the page reloads once instead
 * (docs/ops/next-skew-protection.md).
 */
export default function SiteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { reloading, retry } = useSkewRecovery(error, reset);

  useEffect(() => {
    console.error("[SiteError]", error);
  }, [error]);

  if (reloading) {
    return (
      <div role="status" className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
        Updating to the latest version…
      </div>
    );
  }

  return (
    <section className="mx-auto flex min-h-[50vh] max-w-2xl flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">The page could not be shown. Please try again.</p>
      <button
        type="button"
        onClick={retry}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
      >
        Try again
      </button>
    </section>
  );
}
