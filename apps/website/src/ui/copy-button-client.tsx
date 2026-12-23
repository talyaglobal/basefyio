"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { trackDocsEvent } from "@/lib/analytics-events";
import { Button } from "./button";

export type CopyState = "idle" | "copied" | "failed";

/** The sentence a polite status region announces for each outcome of a copy (ui.copy). */
export type CopyStatusText = Record<Exclude<CopyState, "idle">, string>;

/**
 * Copies text to the clipboard and reports "copied" or "failed" for two seconds, then "idle".
 * Shared by CopyButton and CommandPill.
 */
export function useCopy(text: string, onCopied?: () => void): { state: CopyState; copy: () => Promise<void> } {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: CopyState = "failed";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        next = "copied";
        onCopied?.();
      }
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return { state, copy };
}

export interface CopyButtonClientProps {
  text: string;
  /** What the button says in each state. */
  labels: Record<CopyState, ReactNode>;
  status: CopyStatusText;
  event?: { name: string; params?: Record<string, string> };
  className?: string;
  /** The language of the words, set where it may differ from the text around the button. */
  lang?: string;
  dir?: "ltr" | "rtl";
}

/** The browser half of CopyButton (copy-button.tsx), which gives it the words. */
export function CopyButtonClient({ text, labels, status, event, className, lang, dir }: CopyButtonClientProps) {
  const { state, copy } = useCopy(text, event ? () => trackDocsEvent(event.name, event.params) : undefined);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        icon={state === "copied" ? Check : Copy}
        onClick={() => void copy()}
        className={className}
        lang={lang}
        dir={dir}
      >
        {labels[state]}
      </Button>
      <span role="status" className="sr-only" lang={lang} dir={dir}>
        {state === "idle" ? "" : status[state]}
      </span>
    </>
  );
}
