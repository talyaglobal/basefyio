import type { ComponentType, ReactNode } from "react";
import NextLink from "next/link";
import { Button } from "@/ui/button";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link, linkClass } from "@/ui/link";
import { cx } from "@/ui/cx";

/**
 * Building blocks of the content templates (compare, use cases, integrations, guides, learn,
 * blog, about, legal). They hold the shared layout so each template only states its content:
 * a tinted header panel (with an optional line-art illustration), hairline-separated blocks with
 * a cobalt accent beside each title, ruled lists under a cobalt rule.
 */

/** A column of text, about 68 characters a line, inside the wider page container. */
export function Measure({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("max-w-[45rem]", className)}>{children}</div>;
}

export function PageHeader({
  title,
  lead,
  meta,
  art: Art,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  /** One plain line under the lead: author, date. */
  meta?: ReactNode;
  /** A line-art illustration (components/illustrations) shown beside the title from md up. */
  art?: ComponentType<{ className?: string }>;
  children?: ReactNode;
}) {
  return (
    <header className="mb-10 rounded-[8px] border border-brand-border bg-brand-subtle md:mb-12">
      <div
        className={cx(
          "grid gap-6 px-6 py-8 md:px-10 md:py-12",
          Art && "md:grid-cols-[minmax(0,1fr)_14rem] md:items-center lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-12",
        )}
      >
        <div className="min-w-0">
          <span aria-hidden="true" className="mb-5 block h-1 w-10 rounded-[2px] bg-gold" />
          <Heading level={1} size="site-h1">
            {title}
          </Heading>
          {lead ? <Lead className="mt-4">{lead}</Lead> : null}
          {meta ? <p className="mt-3 text-body-sm text-muted-foreground">{meta}</p> : null}
          {children}
        </div>
        {Art ? <Art className="hidden md:block" /> : null}
      </div>
    </header>
  );
}

/** A block of a page: a hairline across the column, a heading, then its content. */
export function Block({
  title,
  id,
  children,
  className,
  first = false,
}: {
  title?: ReactNode;
  id?: string;
  children: ReactNode;
  className?: string;
  /** The first block under the page header: no rule and no extra space above. */
  first?: boolean;
}) {
  return (
    <section id={id} className={cx(first ? null : "mt-10 border-t border-border pt-8 md:mt-12", className)}>
      {title ? (
        <div className="mb-4 flex items-start gap-3">
          <span aria-hidden="true" className="mt-1 block h-6 w-1 shrink-0 rounded-[2px] bg-primary" />
          <Heading level={2} size="doc-h2">
            {title}
          </Heading>
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface IndexItem {
  href: string;
  title: ReactNode;
  description: ReactNode;
  meta?: ReactNode;
}

/** A ruled list of pages: name on the left, what it is on the right. Replaces a grid of cards. */
export function IndexList({ items, headingLevel = 2 }: { items: IndexItem[]; headingLevel?: 2 | 3 }) {
  const H = `h${headingLevel}` as const;
  return (
    <ul className="border-t-[1.5px] border-primary">
      {items.map((item) => (
        <li
          key={item.href}
          className="grid gap-1 border-b border-border py-4 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] md:gap-x-8"
        >
          <div className="flex flex-wrap items-baseline gap-x-3">
            <H className="text-prose font-medium">
              <NextLink href={item.href} className={linkClass}>
                {item.title}
              </NextLink>
            </H>
            {item.meta ? <span className="text-body-sm text-muted-foreground">{item.meta}</span> : null}
          </div>
          <p className="text-body text-muted-foreground">{item.description}</p>
        </li>
      ))}
    </ul>
  );
}

/** Questions and answers as a ruled list. Visible text, so it matches the FAQPage structured data. */
export function FaqList({ faqs }: { faqs: Array<{ question: string; answer: string }> }) {
  return (
    <dl className="max-w-[45rem] border-t-[1.5px] border-foreground">
      {faqs.map((faq) => (
        <div key={faq.question} className="border-b border-border py-4">
          <dt className="text-prose font-medium text-foreground">{faq.question}</dt>
          <dd className="mt-1.5 text-prose text-muted-foreground">{faq.answer}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Plain links in a row, for "more comparisons" and "related terms". */
export function LinkRow({ items }: { items: Array<{ href: string; label: string }> }) {
  return (
    <ul className="flex flex-wrap gap-x-6 gap-y-2 text-prose">
      {items.map((item) => (
        <li key={item.href}>
          <Link href={item.href}>{item.label}</Link>
        </li>
      ))}
    </ul>
  );
}

/** The one ask at the end of a page: a sentence and a single primary button. */
export function NextStep({
  title,
  text,
  href,
  label,
  also,
}: {
  title: string;
  text: string;
  href: string;
  label: string;
  /** A plain link beside the button, e.g. "Read the docs". */
  also?: { href: string; label: string };
}) {
  return (
    <Block title={title}>
      <p className="max-w-[45rem] text-prose text-muted-foreground">{text}</p>
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button href={href} variant="primary">
          {label}
        </Button>
        {also ? (
          <Link href={also.href} className="text-prose">
            {also.label}
          </Link>
        ) : null}
      </div>
    </Block>
  );
}

/** A bulleted list of sources that open in a new tab. */
export function SourceList({ sources }: { sources: Array<{ url: string; label: string }> }) {
  return (
    <ul className="list-disc space-y-1 pl-6 text-prose text-muted-foreground marker:text-faint">
      {sources.map((src) => (
        <li key={src.url}>
          <Link href={src.url} newTab>
            {src.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "Last updated: 14 December 2026" with the machine-readable date. */
export function formatLongDate(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** A ruled list of titled points: the replacement for a grid of feature cards. */
export function PointList({ items }: { items: Array<{ title: string; body: string }> }) {
  return (
    <ul className="border-t-[1.5px] border-primary">
      {items.map((item) => (
        <li
          key={item.title}
          className="grid gap-1 border-b border-border py-4 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] md:gap-x-8"
        >
          <h3 className="text-prose font-medium text-foreground">{item.title}</h3>
          <p className="text-body text-muted-foreground">{item.body}</p>
        </li>
      ))}
    </ul>
  );
}
