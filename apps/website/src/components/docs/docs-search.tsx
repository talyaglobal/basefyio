"use client";

import { Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { Fragment, useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useSiteLocale } from "@/components/i18n/locale-provider";
import { localizeHref } from "@/lib/i18n/href";
import { englishText } from "@/lib/i18n/text-language";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { LocaleAnchor } from "@/ui/locale-link";
import { TextButton } from "@/ui/text-button";
import { trackDocsEvent, safeQuery } from "@/lib/analytics-events";
import { markMatches, searchDocs, type Hit, type SearchRecord } from "@/lib/docs-search-engine";
import { docsPath } from "@/lib/public-hosts";
import { fillParts, fillText } from "@/lib/fill-text";

/** The words of the search. `noMatch`, `corrected` and the key hints keep their {places}, filled in here. */
export type DocsSearchText = Record<
  | "open"
  | "closeSearch"
  | "title"
  | "placeholder"
  | "close"
  | "failed"
  | "loading"
  | "hint"
  | "noMatch"
  | "corrected"
  | "results"
  | "toMove"
  | "toOpen"
  | "toClose",
  string
>;

/**
 * The index is built at build time from the docs content, one per language with an address of its own
 * (/api/docs-search, /api/docs-search/tr), and fetched once, on first open. The language of a page never changes while
 * it is open: another language is a new document.
 */
let indexPromise: Promise<SearchRecord[]> | null = null;
function loadIndex(locale: string): Promise<SearchRecord[]> {
  indexPromise ??= fetch(locale === "en" ? "/api/docs-search" : `/api/docs-search/${locale}`)
    // A server of the release before knows only the English index.
    .then((r) => (r.status === 404 ? fetch("/api/docs-search") : r))
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { records: SearchRecord[] }) => d.records)
    .catch((e) => {
      indexPromise = null;
      throw e;
    });
  return indexPromise;
}

/** Bold every occurrence of the search terms; no colour, so it reads as emphasis, not a link. */
function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {markMatches(text, query).map((part, i) =>
        part.match ? (
          <strong key={i} className="font-semibold text-foreground">
            {part.text}
          </strong>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

/** One keyboard hint: the keys stand where the message puts them. */
function KeyHint({ text, keys }: { text: string; keys: ReactNode }) {
  return (
    <span>
      {fillParts<ReactNode>(text, { keys }).map((part, i) => (
        <Fragment key={i}>{part}</Fragment>
      ))}
    </span>
  );
}

/**
 * Full-text search over every docs page, opened with the button, Cmd/Ctrl+K or "/". The index
 * is ours (built from the content, served by this app); nothing is sent to another service.
 */
export function DocsSearch({ className, text }: { className?: string; text: DocsSearchText }) {
  const router = useRouter();
  const { locale } = useSiteLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<SearchRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const triggerId = useId();
  const inputId = useId();
  const listId = useId();
  const titleId = useId();

  const [mac, setMac] = useState(true);
  const result = useMemo(() => (records ? searchDocs(records, query) : { hits: [] as Hit[] }), [records, query]);
  const hits = result.hits;
  // What to highlight: the words that matched (the corrected ones after a typo).
  const marked = result.correctedTo ?? query;

  // The shortcut hint follows the platform: ⌘ K on a Mac, Ctrl K elsewhere (set after mount, so the server and client render agree).
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);

  // Baseline measurement (M1): how many searches, and which ones found nothing. The text of a query
  // goes out only for an empty result and only after safeQuery (never an e-mail, number or key).
  useEffect(() => {
    if (!records || query.trim().length < 3) return;
    const timer = setTimeout(() => {
      trackDocsEvent("docs_search", { results: hits.length, query_length: query.trim().length });
      if (hits.length === 0) {
        const q = safeQuery(query);
        if (q) trackDocsEvent("docs_search_empty", { query: q });
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [records, query, hits.length]);

  const show = useCallback(() => {
    setOpen(true);
    setFailed(false);
    loadIndex(locale)
      .then(setRecords)
      .catch(() => setFailed(true));
  }, [locale]);

  const close = useCallback(() => {
    setOpen(false);
    document.getElementById(triggerId)?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        show();
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        show();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [show]);

  useEffect(() => {
    if (open) document.getElementById(inputId)?.focus();
  }, [open]);

  useEffect(() => setActive(0), [query]);

  /** The plain address; LocaleAnchor and go() pass it through localizeHref. */
  function hrefOf(hit: Hit): string {
    return docsPath(hit.record.href) + (hit.record.anchor ? `#${hit.record.anchor}` : "");
  }

  function go(hit: Hit, position: number) {
    trackDocsEvent("docs_search_click", { position, query_length: query.trim().length });
    setOpen(false);
    setQuery("");
    router.push(localizeHref(hrefOf(hit), locale));
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown" && hits.length) {
      e.preventDefault();
      setActive((a) => (a + 1) % hits.length);
    } else if (e.key === "ArrowUp" && hits.length) {
      e.preventDefault();
      setActive((a) => (a - 1 + hits.length) % hits.length);
    } else if (e.key === "Enter" && hits[active]) {
      e.preventDefault();
      go(hits[active], active + 1);
    } else if (e.key === "Tab") {
      // Keep focus in the dialog: the input and the close button are its only stops.
      e.preventDefault();
      document.getElementById(inputId)?.focus();
    }
  }

  return (
    <>
      <Button id={triggerId} variant="secondary" icon={Search} onClick={show} className={cx("justify-start text-muted-foreground", className)} aria-haspopup="dialog">
        <span className="flex-1 text-left">{text.open}</span>
        <span className="hidden items-center gap-0.5 sm:inline-flex [@media(pointer:coarse)]:hidden" aria-hidden="true">
          <Kbd>{mac ? "⌘" : "Ctrl"}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </Button>

      {/* In a portal: the docs bar is sticky (its own stacking layer), which would keep the dialog under the site header. */}
      {open ? createPortal(
        <div className="fixed inset-0 z-[70] flex items-start justify-center px-4 pt-[10vh]" onKeyDown={onKeyDown}>
          <TextButton aria-label={text.closeSearch} tabIndex={-1} className="absolute inset-0 bg-foreground/40" onClick={close}>
            {""}
          </TextButton>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="relative flex max-h-[75vh] w-full max-w-[40rem] flex-col overflow-hidden rounded-[8px] border border-border bg-popover shadow-float"
          >
            <h2 id={titleId} className="sr-only">
              {text.title}
            </h2>
            <div className="flex items-center gap-2 border-b border-border p-3">
              <Search aria-hidden="true" size={16} strokeWidth={1.5} className="shrink-0 text-faint" />
              <Input
                id={inputId}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={text.placeholder}
                aria-label={text.title}
                role="combobox"
                aria-expanded={hits.length > 0}
                aria-controls={listId}
                aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
                autoComplete="off"
                spellCheck={false}
                className="border-0 px-1 focus-visible:outline-none"
              />
              <Button variant="ghost" size="sm" icon={X} onClick={close} tabIndex={-1}>
                <span className="sr-only">{text.close}</span>
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {failed ? (
                <p className="px-2 py-3 text-body text-muted-foreground">{text.failed}</p>
              ) : !records ? (
                <p className="px-2 py-3 text-body text-muted-foreground">{text.loading}</p>
              ) : !query.trim() ? (
                <p className="px-2 py-3 text-body text-muted-foreground">{text.hint}</p>
              ) : hits.length === 0 ? (
                <p className="px-2 py-3 text-body text-muted-foreground">{fillText(text.noMatch, { query })}</p>
              ) : (
                <>
                {result.correctedTo ? (
                  <p className="px-3 pb-1 pt-1 text-body-sm text-muted-foreground">
                    {fillText(text.corrected, { query: query.trim(), corrected: result.correctedTo })}
                  </p>
                ) : null}
                <ul id={listId} role="listbox" aria-label={text.results} className="flex flex-col">
                  {hits.map((hit, i) => (
                    <li
                      key={`${hit.record.href}#${hit.record.anchor ?? ""}`}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === active}
                      onMouseEnter={() => setActive(i)}
                      className={cx("rounded-[6px]", i === active ? "bg-selected" : "")}
                    >
                      {/* A real link: it opens in a new tab with Ctrl/Cmd-click and its address can be copied. A plain click stays in the page. */}
                      <LocaleAnchor
                        href={hrefOf(hit)}
                        tabIndex={-1}
                        {...(hit.record.lang ? englishText(locale) : null)}
                        className="block rounded-[6px] px-3 py-2"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                          e.preventDefault();
                          go(hit, i + 1);
                        }}
                      >
                        <p className="text-body font-medium text-foreground">
                          {hit.record.anchor ? (
                            <>
                              <span className="text-muted-foreground">{hit.record.page} / </span>
                              <Marked text={hit.record.title} query={marked} />
                            </>
                          ) : (
                            <Marked text={hit.record.title} query={marked} />
                          )}
                        </p>
                        {hit.snippet ? (
                          <p className="mt-0.5 line-clamp-2 text-body-sm text-muted-foreground">
                            <Marked text={hit.snippet} query={marked} />
                          </p>
                        ) : null}
                      </LocaleAnchor>
                    </li>
                  ))}
                </ul>
                </>
              )}
            </div>
            <p className="flex items-center gap-3 border-t border-border px-4 py-2 text-caption text-muted-foreground [@media(pointer:coarse)]:hidden">
              <KeyHint
                text={text.toMove}
                keys={
                  <>
                    <Kbd>↑</Kbd> <Kbd>↓</Kbd>
                  </>
                }
              />
              <KeyHint text={text.toOpen} keys={<Kbd>Enter</Kbd>} />
              <KeyHint text={text.toClose} keys={<Kbd>Esc</Kbd>} />
            </p>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
