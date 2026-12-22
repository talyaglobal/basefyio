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
  /** "pill" (default) stands alone; "control" has the height and corners of a large Button, to sit beside one. */
  shape?: "pill" | "control";
  className?: string;
}

/**
 * One shell command in a pill: a "$" prompt (not copied, not selectable), the command in mono, and
 * a copy button at the right end. The outcome of a copy is announced through a polite status region.
 */
export function CommandPill({ command, tone = "page", shape = "pill", className }: CommandPillProps) {
  const { state, copy } = useCopy(command);
  const stage = tone === "stage";
  const Icon = state === "copied" ? Check : Copy;
  const word = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";

  return (
    <div className={cx("relative inline-flex max-w-full", className)}>
      <button
        type="button"
        onClick={() => void copy()}
        title={word}
        className={cx(
          cx(shape === "control" ? "h-control-lg gap-2 rounded-[10px] pl-3 pr-2.5" : cx(pill.pill, "h-11 gap-3 pl-4 pr-3"), "group inline-flex w-full max-w-full cursor-pointer items-center justify-between border text-left transition-colors duration-fast ease-site"),
          stage
            ? "border-stage-muted/30 bg-stage-chip text-stage-foreground hover:border-stage-muted/60"
            : "border-border-strong bg-background text-foreground shadow-raised hover:border-faint/60 hover:bg-subtle",
        )}
      >
        <code className="min-w-0 truncate text-code">
          <span aria-hidden="true" className={cx("select-none", stage ? "text-stage-muted" : "text-faint")}>
            ${" "}
          </span>
          {command}
        </code>
        <span
          aria-hidden="true"
          className={cx(
            "inline-flex shrink-0 items-center gap-1.5 text-body-sm",
            state === "copied" ? "text-brand-text" : stage ? "text-stage-muted group-hover:text-stage-foreground" : "text-muted-foreground group-hover:text-foreground",
          )}
        >
          {state === "idle" ? null : <span>{state === "copied" ? "Copied" : "Copy failed"}</span>}
          <Icon size={16} strokeWidth={1.5} />
        </span>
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
