"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";

/** The page's words, read on the server from the `cliConnect` messages. */
export type CliConnectText = {
  invalidTitle: string;
  /** The sentence that names the command, with the command drawn as code. */
  invalidBody: ReactNode;
  title: string;
  intro: string;
  listTitle: string;
  permissions: string[];
  allow: string;
  cancel: string;
};

export function CliConnectContent({ text }: { text: CliConnectText }) {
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
          {text.invalidTitle}
        </Heading>
        <p className="mt-3 text-prose text-muted-foreground">
          {text.invalidBody}
        </p>
      </Container>
    );
  }

  return (
    <Container size="prose" as="main" id="main" className="py-16 md:py-24">
      <Heading level={1} size="doc-h1">
        {text.title}
      </Heading>
      <p className="mt-3 text-prose text-muted-foreground">
        {text.intro}
      </p>

      <p className="mb-2 mt-8 text-body-sm font-medium text-foreground">{text.listTitle}</p>
      <ul className="border-t-[1.5px] border-foreground">
        {text.permissions.map((item) => (
          <li key={item} className="border-b border-border py-2 text-body text-foreground">
            {item}
          </li>
        ))}
      </ul>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={handleAllow}>
          {text.allow}
        </Button>
        <Button variant="secondary" onClick={handleDeny}>
          {text.cancel}
        </Button>
      </div>
    </Container>
  );
}
