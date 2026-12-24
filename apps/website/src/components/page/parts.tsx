import type { ComponentType, ReactNode } from "react";
import { LocaleLink } from "@/ui/locale-link";
import { ArrowRight } from "lucide-react";
import { Accordion } from "@/ui/accordion";
import { Button } from "@/ui/button";
import { Glyph, type GlyphName } from "@/ui/glyph";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { cx } from "@/ui/cx";
import type { TextLanguage } from "@/lib/i18n/text-language";

/**
 * Building blocks of the content templates (compare, use cases, integrations, guides, learn,
 * blog, about, legal). They hold the shared layout so each template only states its content:
 * a plain header (breadcrumb, h1, lead, meta) on the page ground, hairline-separated blocks,
 * rows with a glyph for lists of pages, the accordion for questions.
 *
 * `language` props mark record text (a title, a row of a comparison) that has no translation on a page
 * in another language; the words of the template around it stay in the page's language.
 */

/** A column of text, about 68 characters a line, inside the wider page container. */
export function Measure({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("max-w-[45rem]", className)}>{children}</div>;
}

export function PageHeader({
  title,
  lead,
  language,
  meta,
  breadcrumb,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  /** The language of the title and the lead. */
  language?: TextLanguage;
  /** One plain line under the lead: author, date, reading time. */
  meta?: ReactNode;
  /** The breadcrumb, when the page renders it inside the header rather than above it. */
  breadcrumb?: ReactNode;
  /** Retired: the illustration slot is gone. Accepted and ignored so old callers still compile. */
  art?: ComponentType<{ className?: string }>;
  children?: ReactNode;
}) {
  return (
    <header className="mb-12 md:mb-16">
      {breadcrumb}
      <div className="min-w-0">
        <Heading level={1} size="site-h1" className="max-w-[48rem] text-balance" {...language}>
          {title}
        </Heading>
        {lead ? <Lead className="mt-5 max-w-[44rem]" {...language}>{lead}</Lead> : null}
        {children}
        {meta ? <p className="mt-4 text-body-sm text-muted-foreground">{meta}</p> : null}
      </div>
    </header>
  );
}

/**
 * Puts a `Table` (ui/table) in a rounded, bordered frame with a soft shadow, like the pricing tables,
 * without touching the primitive: the frame is drawn on the table's scroll region.
 */
export function TableSurface({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "[&_[role=region]]:rounded-lg [&_[role=region]]:border [&_[role=region]]:border-border [&_[role=region]]:bg-background [&_[role=region]]:shadow-soft-sm",
        "[&_table]:border-t-0 [&_caption]:px-4 [&_caption]:pt-3 [&_:is(td,th)]:!px-4 [&_tbody_tr:last-child>*]:border-b-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A block of a page: a hairline across the column, a heading, then its content. */
export function Block({
  title,
  titleLanguage,
  id,
  children,
  className,
  first = false,
}: {
  title?: ReactNode;
  titleLanguage?: TextLanguage;
  id?: string;
  children: ReactNode;
  className?: string;
  /** The first block under the page header: no rule and no extra space above. */
  first?: boolean;
}) {
  return (
    <section id={id} className={cx("scroll-mt-24", first ? null : "mt-12 border-t border-border pt-10 md:mt-16 md:pt-12", className)}>
      {title ? (
        <Heading level={2} size="doc-h2" className="mb-5 text-balance" {...titleLanguage}>
          {title}
        </Heading>
      ) : null}
      {children}
    </section>
  );
}

export interface IndexItem {
  href: string;
  /** Overrides the list's glyph for this row. */
  glyph?: GlyphName;
  title: ReactNode;
  description: ReactNode;
  meta?: ReactNode;
  /** The language of the title, the description and the meta. */
  language?: TextLanguage;
  /** A line under the description, e.g. the "Uses" chips of a use case. */
  extra?: ReactNode;
}

/**
 * A list of pages as rows: glyph, title, one line, arrow. Hairlines between rows; hover changes the
 * title colour and the arrow only. The whole row is the link.
 */
export function IndexList({
  items,
  headingLevel = 2,
  glyph = "docs",
}: {
  items: IndexItem[];
  headingLevel?: 2 | 3;
  /** The glyph of the hub (compare, use-cases, integrations, guides, learn, blog). */
  glyph?: GlyphName;
}) {
  const H = `h${headingLevel}` as const;
  return (
    <ul className="border-t border-border">
      {items.map((item) => (
        <li key={item.href} className="group relative border-b border-border">
          <div className="flex items-start gap-4 py-5 pr-1 transition-colors duration-fast ease-site md:gap-5">
            <Glyph name={item.glyph ?? glyph} size={24} className="mt-0.5 text-brand-text" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <H className="text-prose font-medium text-foreground transition-colors duration-fast ease-site group-hover:text-brand-text" {...item.language}>
                  <LocaleLink
                    href={item.href}
                    className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
                  >
                    {item.title}
                  </LocaleLink>
                </H>
                {item.meta ? <span className="text-body-sm text-muted-foreground" {...item.language}>{item.meta}</span> : null}
              </div>
              <p className="mt-1 max-w-[42rem] text-body text-muted-foreground" {...item.language}>{item.description}</p>
              {item.extra ? <div className="mt-3">{item.extra}</div> : null}
            </div>
            <ArrowRight
              aria-hidden="true"
              size={16}
              strokeWidth={1.5}
              className="mt-1.5 shrink-0 text-faint transition-colors duration-fast ease-site group-hover:text-brand-text"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Questions and answers in the accordion. Every answer is in the DOM, so it matches the FAQPage structured data. */
export function FaqList({ faqs, language }: { faqs: Array<{ question: string; answer: string }>; language?: TextLanguage }) {
  return (
    <Accordion
      className="max-w-[45rem]"
      headingLevel={3}
      language={language}
      items={faqs.map((faq, i) => ({ id: `faq-${i + 1}`, title: faq.question, content: <p>{faq.answer}</p> }))}
    />
  );
}

/** Plain links in a row, for "more comparisons" and "related terms". */
export function LinkRow({ items, language }: { items: Array<{ href: string; label: string; language?: TextLanguage }>; language?: TextLanguage }) {
  return (
    <ul className="flex flex-wrap gap-2" {...language}>
      {items.map((item) => (
        <li key={item.href} {...item.language}>
          <LocaleLink
            href={item.href}
            className="inline-flex h-control items-center rounded-[10px] border border-border bg-background px-3 text-body text-foreground transition-colors duration-fast ease-site hover:border-brand-border hover:text-brand-text"
          >
            {item.label}
          </LocaleLink>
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
      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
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
export function SourceList({ sources, language }: { sources: Array<{ url: string; label: string }>; language?: TextLanguage }) {
  return (
    <ul className="space-y-2 border-t border-border pt-4 text-body text-muted-foreground" {...language}>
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

/** A list of titled points in two columns from md: title, then the sentence, under a hairline. */
export function PointList({ items, language }: { items: Array<{ title: string; body: string }>; language?: TextLanguage }) {
  return (
    <ul className="grid gap-x-12 md:grid-cols-2" {...language}>
      {items.map((item) => (
        <li key={item.title} className="border-t border-border py-5">
          <h3 className="text-prose font-medium text-foreground">{item.title}</h3>
          <p className="mt-1.5 text-body text-muted-foreground">{item.body}</p>
        </li>
      ))}
    </ul>
  );
}
