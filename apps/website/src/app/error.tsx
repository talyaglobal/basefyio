"use client";

import { useEffect } from "react";
import { useErrorText } from "@/lib/i18n/use-error-text";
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
  const { text } = useErrorText();

  useEffect(() => {
    console.error("[SiteError]", error);
  }, [error]);

  if (reloading) {
    return (
      <div role="status" className="flex min-h-[50vh] items-center justify-center text-body text-muted-foreground">
        {text.updating}
      </div>
    );
  }

  return (
    <Container className="flex min-h-[50vh] flex-col items-start justify-center gap-4 py-16">
      <Heading level={1} size="doc-h1">
        {text.title}
      </Heading>
      <p className="text-prose text-muted-foreground">{text.body}</p>
      <Button variant="primary" onClick={retry}>
        {text.retry}
      </Button>
    </Container>
  );
}
