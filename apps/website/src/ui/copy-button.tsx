"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./button";

export interface CopyButtonProps {
  /** The exact text that goes to the clipboard. */
  text: string;
  /** What is copied, for screen readers: "SQL" makes the button "Copy SQL". */
  subject?: string;
  className?: string;
}

const STATUS = {
  idle: "",
  copied: "Copied to the clipboard.",
  failed: "Could not copy: the clipboard is not available here. Select the text and copy it instead.",
} as const;

/**
 * The only client part of CodeBlock. Shows "Copied" for two seconds; if the clipboard is not
 * available (an insecure origin, a denied permission) it shows "Copy failed". The outcome is
 * announced through a polite status region beside the button, so the button keeps its name
 * ("Copy SQL") and the reset to "Copy" is not read out.
 */
export function CopyButton({ text, subject, className }: CopyButtonProps) {
  const [state, setState] = useState<keyof typeof STATUS>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: keyof typeof STATUS = "failed";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        next = "copied";
      }
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  const word = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        icon={state === "copied" ? Check : Copy}
        onClick={() => void copy()}
        className={className}
      >
        {word}
        {subject ? <span className="sr-only"> {subject}</span> : null}
      </Button>
      <span role="status" className="sr-only">
        {STATUS[state]}
      </span>
    </>
  );
}
