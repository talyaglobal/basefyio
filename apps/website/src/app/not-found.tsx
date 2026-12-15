import { SiteShell } from "@/components/site-shell";
import type { Metadata } from "next";
import { docsUrl } from "@/lib/public-hosts";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <SiteShell>
      <Container className="py-20 md:py-32">
        <p className="mb-4 text-body-sm font-medium text-brand-text">Error 404</p>
        <Heading level={1} size="site-h1" className="max-w-[40rem] text-balance">
          This page does not exist
        </Heading>
        <Lead className="mt-5 max-w-[36rem]">The address may have changed or never existed. Try one of these instead.</Lead>
        <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Button href="/" variant="primary" size="lg">
            Home
          </Button>
          <Link href={docsUrl()} className="text-prose">
            Docs
          </Link>
          <Link href="/pricing" className="text-prose">
            Pricing
          </Link>
        </div>
      </Container>
    </SiteShell>
  );
}
