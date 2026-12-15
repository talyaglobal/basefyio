"use client";

import { useEffect } from "react";
import { useSkewRecovery } from "@/lib/use-skew-recovery";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";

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
      <div role="status" className="flex min-h-[50vh] items-center justify-center text-body text-muted-foreground">
        Updating to the latest version…
      </div>
    );
  }

  return (
    <Container className="flex min-h-[50vh] flex-col items-start justify-center gap-4 py-16">
      <Heading level={1} size="doc-h1">
        Something went wrong
      </Heading>
      <p className="text-prose text-muted-foreground">The page could not be shown. Please try again.</p>
      <Button variant="primary" onClick={retry}>
        Try again
      </Button>
    </Container>
  );
}
