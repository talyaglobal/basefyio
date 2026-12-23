"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { trackDocsEvent } from "@/lib/analytics-events";

const STATUS = {
  idle: "",
  copied: "The page is on the clipboard as Markdown.",
  failed: "Could not copy: open the Markdown version and copy it from there.",
} as const;

/**
 * Copies the page's Markdown twin (the same file "View as Markdown" opens) to the clipboard, for
 * pasting into an issue, a chat or an AI assistant. The text is fetched on click, so the page
 * does not carry it twice.
 */
export function CopyMarkdownButton({ href }: { href: string }) {
  const [state, setState] = useState<keyof typeof STATUS>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: keyof typeof STATUS = "failed";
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
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy as Markdown"}
      </Button>
      <span role="status" className="sr-only">
        {STATUS[state]}
      </span>
    </>
  );
}
