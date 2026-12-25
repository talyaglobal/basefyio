"use client";

import { Check, Copy } from "lucide-react";
import { useCopy, type CopyState, type CopyStatusText } from "./copy-button-client";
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

export interface CommandPillClientProps extends CommandPillProps {
  /** The short word for each state: the tooltip, and the visible outcome. */
  words: Record<CopyState, string>;
  /** What a screen reader hears for the button in each state, the command included. */
  names: Record<CopyState, string>;
  status: CopyStatusText;
}

/** The browser half of CommandPill (command-pill.tsx), which gives it the words. */
export function CommandPillClient({ command, tone = "page", shape = "pill", className, words, names, status }: CommandPillClientProps) {
  const { state, copy } = useCopy(command);
  const stage = tone === "stage";
  const Icon = state === "copied" ? Check : Copy;

  return (
    <div className={cx("relative inline-flex max-w-full", className)}>
      <button
        type="button"
        onClick={() => void copy()}
        title={words[state]}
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
            "inline-flex shrink-0 items-center text-body-sm",
            state === "copied" ? "text-brand-text" : stage ? "text-stage-muted group-hover:text-stage-foreground" : "text-muted-foreground group-hover:text-foreground",
          )}
        >
          {/* A label above the pill, out of the flow: a click changes no size, so nothing beside the pill moves. */}
          {state === "idle" ? null : (
            <span className={cx("absolute bottom-full right-0 z-10 mb-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 shadow-raised", stage ? "border-stage-muted/30 bg-stage-chip text-stage-foreground" : "border-border-strong bg-background")}>
              {words[state]}
            </span>
          )}
          <Icon size={16} strokeWidth={1.5} />
        </span>
        <span className="sr-only">
          {names[state]}
        </span>
      </button>
      <span role="status" className="sr-only">
        {state === "idle" ? "" : status[state]}
      </span>
    </div>
  );
}
