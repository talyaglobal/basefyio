import { ArrowRight } from "lucide-react";
import NextLink from "next/link";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { Container } from "@/ui/container";
import { InlineCode } from "@/ui/inline-code";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";

/**
 * Block 3: one row of text chips, each linking to its integration guide (the same registry that
 * builds /integrations/[slug]). Names only: no third-party logos.
 */
export function WorksWith() {
  return (
    <Section spacing="compact" rule={false} aria-labelledby="works-with-title" data-home-section="works-with">
      <Container className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-10">
        <div className="flex shrink-0 flex-col gap-1 lg:w-56 lg:pt-1.5">
          <h2 id="works-with-title" className="text-title-sm text-foreground">
            Works with your stack
          </h2>
          <p className="text-body-sm text-muted-foreground">
            A guide for each, with <InlineCode className="whitespace-nowrap">basefyio-js</InlineCode>.
          </p>
        </div>
        <ul className="flex flex-wrap gap-2">
          {INTEGRATIONS.map((i) => (
            <li key={i.slug}>
              <NextLink
                href={`/integrations/${i.slug}`}
                className="inline-flex h-9 items-center rounded-[10px] border border-border bg-background px-3.5 text-body font-medium text-foreground shadow-soft-sm transition-colors duration-fast ease-site hover:border-border-strong hover:bg-subtle"
              >
                {i.name}
              </NextLink>
            </li>
          ))}
          <li className="flex items-center pl-2">
            <Link href="/integrations" className="inline-flex items-center gap-1 text-body">
              All integrations
              <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
            </Link>
          </li>
        </ul>
      </Container>
    </Section>
  );
}
