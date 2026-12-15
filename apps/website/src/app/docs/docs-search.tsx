"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import { DOCS_NAV_ITEMS } from "./docs-nav-items";
import { docsPath } from "@/lib/public-hosts";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { TextButton } from "@/ui/text-button";

/**
 * Lightweight docs search over the shared nav source (page titles + curated
 * keywords). Filters as you type and navigates to the matching page. No
 * backend or external index needed.
 */
export function DocsSearch() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return DOCS_NAV_ITEMS.filter((item) => {
      const haystack = [item.label, ...(item.keywords ?? [])].join(" ").toLowerCase();
      return q.split(/\s+/).every((term) => haystack.includes(term));
    }).slice(0, 8);
  }, [query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function go(href: string) {
    setOpen(false);
    setQuery("");
    router.push(docsPath(href));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!results.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[active].href);
    }
  }

  return (
    <div ref={containerRef} className="relative mb-4">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
      <Input
        type="text"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => query && setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Search docs…"
        className="pl-8 pr-9"
        aria-label="Search documentation"
      />
      {query && (
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          onClick={() => {
            setQuery("");
            setOpen(false);
          }}
          className="absolute right-0.5 top-1/2 -translate-y-1/2 px-1.5"
          aria-label="Clear search"
        >
          <span className="sr-only">Clear</span>
        </Button>
      )}

      {open && query.trim() && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-[8px] border border-border bg-popover shadow-float">
          {results.length === 0 ? (
            <p className="px-3 py-3 text-body-sm text-muted-foreground">No matches for “{query}”.</p>
          ) : (
            results.map((item, i) => (
              <TextButton
                key={item.href}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(item.href)}
                className={`block w-full px-3 py-2 text-left text-body transition-colors duration-fast ${
                  i === active ? "bg-selected text-link" : "text-foreground hover:bg-hover"
                }`}
              >
                {item.label}
              </TextButton>
            ))
          )}
        </div>
      )}
    </div>
  );
}
