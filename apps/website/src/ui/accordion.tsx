import type { ReactNode } from "react";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { cx } from "./cx";
import styles from "./accordion.module.css";

export interface AccordionItem {
  /** Stable key; also the anchor of the row, so a link can open it (#id). */
  id: string;
  /** The question or row title, as the reader would ask it. */
  title: ReactNode;
  /** The answer. Stays in the DOM when closed (find-in-page and FAQPage JSON-LD read it). */
  content: ReactNode;
  defaultOpen?: boolean;
}

export interface AccordionProps {
  items: AccordionItem[];
  /** Give each title a heading level so the rows sit in the page outline (an FAQ). */
  headingLevel?: 2 | 3 | 4;
  /** A hairline above the first row too (default), for a list that stands on its own. */
  ruleTop?: boolean;
  /** The language of the rows, when they are record text without a translation. */
  language?: TextLanguage;
  className?: string;
}

/**
 * Rows that open and close, on the native <details> element: works without JavaScript, the browser
 * finds text inside closed rows, and the content is always in the DOM. Hairlines between rows; a
 * plus at the right that turns into a minus. Where the browser supports it the row's height eases
 * open in 200ms (off under reduced motion).
 */
export function Accordion({ items, headingLevel, ruleTop = true, language, className }: AccordionProps) {
  const Heading = headingLevel ? (`h${headingLevel}` as const) : null;
  return (
    <div className={cx(ruleTop && "border-t border-border", className)} {...language}>
      {items.map((item) => {
        const title = <span className="text-prose font-medium text-foreground">{item.title}</span>;
        return (
          <details key={item.id} id={item.id} open={item.defaultOpen} className={cx(styles.item, "group border-b border-border")}>
            <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-4 focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
              {Heading ? <Heading className="contents">{title}</Heading> : title}
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                className="mt-[5px] shrink-0 text-muted-foreground transition-colors duration-fast ease-site group-hover:text-brand-text"
              >
                <path d="M3 8h10" />
                <path d="M8 3v10" className={styles.vertical} />
              </svg>
            </summary>
            <div className="max-w-[44rem] pb-5 pr-10 text-prose text-muted-foreground [&>*+*]:mt-3">{item.content}</div>
          </details>
        );
      })}
    </div>
  );
}
