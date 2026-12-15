import { SiteShell } from "@/components/site-shell";
import { docsUrl } from "@/lib/public-hosts";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";

export default function NotFound() {
  return (
    <SiteShell>
      <Container className="py-16 md:py-24">
        <p className="mb-3 text-body-sm text-muted-foreground">Error 404</p>
        <Heading level={1} size="site-h1">
          This page does not exist
        </Heading>
        <Lead className="mt-4">The address may have changed or never existed. Try one of these instead.</Lead>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Button href="/" variant="primary">
            Home
          </Button>
          <Link href={docsUrl()} className="text-prose">
            Docs
          </Link>
          <Link href="/blog" className="text-prose">
            Blog
          </Link>
        </div>
      </Container>
    </SiteShell>
  );
}
