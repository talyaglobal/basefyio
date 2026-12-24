"use client";

import { useEffect, useRef, useState } from "react";
import { Details } from "@/ui/details";
import { cx } from "@/ui/cx";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { revealCurrent } from "./docs-sidebar";

export interface TocEntry {
  id: string;
  title: string;
  depth: 2 | 3;
}

/** A heading counts as "current" once it has scrolled up to this far from the top (the sticky bars end at 7.5rem). */
const CURRENT_LINE = 160;

/**
 * The id of the section being read: the last heading that has reached the line under the sticky
 * bars, or the last heading when the page is scrolled to its end. Null above the first heading.
 * It reads positions on scroll (one frame at a time), so it is right when scrolling up as well.
 */
function useCurrentSection(entries: TocEntry[]): string | null {
  const [current, setCurrent] = useState<string | null>(null);
  const key = entries.map((e) => e.id).join(",");
  useEffect(() => {
    const ids = key ? key.split(",") : [];
    let frame = 0;
    const measure = () => {
      frame = 0;
      let found: string | null = null;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= CURRENT_LINE) found = id;
      }
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (atEnd && ids.length && window.scrollY > 0) found = ids[ids.length - 1];
      setCurrent(found);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.addEventListener("hashchange", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("hashchange", schedule);
    };
  }, [key]);
  return current;
}

function TocList({ entries, current, language, className }: { entries: TocEntry[]; current: string | null; language?: TextLanguage; className?: string }) {
  return (
    <ul className={cx("flex flex-col gap-1.5 border-l border-border", className)} {...language}>
      {entries.map((entry) => {
        const active = entry.id === current;
        return (
          <li key={entry.id}>
            <a
              href={`#${entry.id}`}
              aria-current={active ? "location" : undefined}
              className={cx(
                "-ml-px block border-l text-body-sm transition-colors duration-fast",
                entry.depth === 3 ? "pl-6" : "pl-3",
                active
                  ? "border-brand-text font-medium text-brand-text"
                  : "border-transparent text-muted-foreground hover:border-border-strong hover:text-foreground",
              )}
            >
              {entry.title}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export interface DocsTocProps {
  entries: TocEntry[];
  title: string;
  /** The language of the entries: the headings of the page's body. */
  language?: TextLanguage;
}

/** "On this page" as a rail beside the article, from 1280px up. The current section is marked and kept in view. */
export function DocsTocRail({ entries, title, language }: DocsTocProps) {
  const current = useCurrentSection(entries);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => revealCurrent(ref.current), [current]);
  return (
    <aside
      ref={ref}
      data-docs-scroll
      aria-labelledby="on-this-page"
      className="sticky top-[8rem] hidden max-h-[calc(100vh-9rem)] w-[200px] shrink-0 self-start overflow-y-auto xl:block print:hidden"
    >
      <p id="on-this-page" className="text-body-sm font-medium text-foreground">
        {title}
      </p>
      <TocList entries={entries} current={current} language={language} className="mt-2" />
    </aside>
  );
}

/** Below 1280px the rail has no room: "On this page" is a disclosure above the article, closed until opened. */
export function DocsTocDisclosure({ entries, title, language }: DocsTocProps) {
  const current = useCurrentSection(entries);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => revealCurrent(ref.current), [current]);
  const currentTitle = entries.find((e) => e.id === current)?.title;
  return (
    <div
      ref={ref}
      className="mt-6 xl:hidden print:hidden"
      onClick={(e) => {
        // Following a link closes the list, so the section is not read under it.
        if (e.target instanceof HTMLElement && e.target.closest("a")) e.currentTarget.querySelector("details")?.removeAttribute("open");
      }}
    >
      <Details summary={<>{title}{currentTitle ? <span className="font-normal text-muted-foreground" {...language}> · {currentTitle}</span> : null}</>} className="border-t">
        <div data-docs-scroll className="max-h-72 overflow-y-auto">
          <TocList entries={entries} current={current} language={language} />
        </div>
      </Details>
    </div>
  );
}
