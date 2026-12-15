"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { InlineCode } from "@/ui/inline-code";

function CliConnectContent() {
  const params = useSearchParams();
  const token = params?.get("token") ?? null;
  const portStr = params?.get("port") ?? null;
  const port = portStr ? parseInt(portStr, 10) : NaN;

  // Validate params — both are required and port must be a valid loopback port
  const isValid = token && !isNaN(port) && port >= 1024 && port <= 65535;

  function handleAllow() {
    window.location.href = `http://127.0.0.1:${port}/callback?code=${encodeURIComponent(token!)}`;
  }

  function handleDeny() {
    window.location.href = `http://127.0.0.1:${port}/callback?error=access_denied`;
  }

  if (!isValid) {
    return (
      <Container size="prose" as="main" id="main" className="py-16 md:py-24">
        <Heading level={1} size="doc-h1">
          Invalid request
        </Heading>
        <p className="mt-3 text-prose text-muted-foreground">
          This link is missing required parameters. Please run <InlineCode>basefyio login</InlineCode> again.
        </p>
      </Container>
    );
  }

  return (
    <Container size="prose" as="main" id="main" className="py-16 md:py-24">
      <Heading level={1} size="doc-h1">
        Connect the CLI to your account
      </Heading>
      <p className="mt-3 text-prose text-muted-foreground">
        The basefyio CLI is requesting access to your account. Allow it to manage your projects from the terminal.
      </p>

      <p className="mb-2 mt-8 text-body-sm font-medium text-foreground">The CLI will be able to</p>
      <ul className="border-t-[1.5px] border-foreground">
        {[
          "Read and manage your projects",
          "Run database migrations",
          "Access secrets and environment variables",
        ].map((item) => (
          <li key={item} className="border-b border-border py-2 text-body text-foreground">
            {item}
          </li>
        ))}
      </ul>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={handleAllow}>
          Allow access
        </Button>
        <Button variant="secondary" onClick={handleDeny}>
          Cancel
        </Button>
      </div>
    </Container>
  );
}

// useSearchParams requires a Suspense boundary in Next.js App Router
export default function CliConnectPage() {
  return (
    <Suspense>
      <CliConnectContent />
    </Suspense>
  );
}
