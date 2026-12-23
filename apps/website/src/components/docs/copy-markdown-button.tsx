"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { trackDocsEvent } from "@/lib/analytics-events";

export type CopyMarkdownText = Record<"copy" | "copied" | "failed" | "copiedStatus" | "failedStatus", string>;

/**
 * Copies the page's Markdown twin (the same file "View as Markdown" opens) to the clipboard, for
 * pasting into an issue, a chat or an AI assistant. The text is fetched on click, so the page
 * does not carry it twice.
 */
export function CopyMarkdownButton({ href, text: words }: { href: string; text: CopyMarkdownText }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: "copied" | "failed" = "failed";
    try {
      const text = fetch(href).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))));
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        // Safari only allows the write inside the click: hand it the pending text.
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText(await text);
      }
      next = "copied";
      trackDocsEvent("docs_page_copy");
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <>
      <Button variant="secondary" size="sm" icon={state === "copied" ? Check : Copy} onClick={() => void copy()}>
        {state === "copied" ? words.copied : state === "failed" ? words.failed : words.copy}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" ? words.copiedStatus : state === "failed" ? words.failedStatus : ""}
      </span>
    </>
  );
}
