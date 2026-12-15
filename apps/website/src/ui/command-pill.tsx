"use client";

import { Check, Copy } from "lucide-react";
import { copyStatusText, useCopy } from "./copy-button";
import { cx } from "./cx";
import pill from "./pill.module.css";

export interface CommandPillProps {
  /** The exact command that is copied, without the prompt: "npm install basefyio-js". */
  command: string;
  /** "page" (default) on the page ground, "stage" on the cobalt stage. */
  tone?: "page" | "stage";
  className?: string;
}

/**
 * One shell command in a pill: a "$" prompt (not copied, not selectable), the command in mono, and
 * a copy button at the right end. The outcome of a copy is announced through a polite status region.
 */
export function CommandPill({ command, tone = "page", className }: CommandPillProps) {
  const { state, copy } = useCopy(command);
  const stage = tone === "stage";
  const Icon = state === "copied" ? Check : Copy;
  const word = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";

  return (
    <div
      className={cx(
        cx(pill.pill, "inline-flex h-10 max-w-full items-center gap-2 border pl-4 pr-1"),
        stage ? "border-stage-muted/30 bg-stage-chip text-stage-foreground" : "border-border-strong bg-background text-foreground shadow-raised",
        className,
      )}
    >
      <code className="min-w-0 truncate text-code">
        <span aria-hidden="true" className={cx("select-none", stage ? "text-stage-muted" : "text-faint")}>
          ${" "}
        </span>
        {command}
      </code>
      <button
        type="button"
        onClick={() => void copy()}
        title={word}
        className={cx(
          cx(pill.pill, "inline-flex size-8 shrink-0 items-center justify-center transition-colors duration-fast ease-site"),
          stage
            ? "text-stage-muted hover:bg-stage/60 hover:text-stage-foreground"
            : "text-muted-foreground hover:bg-hover hover:text-foreground",
        )}
      >
        <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
        <span className="sr-only">
          {word} the command {command}
        </span>
      </button>
      <span role="status" className="sr-only">
        {copyStatusText(state)}
      </span>
    </div>
  );
}
