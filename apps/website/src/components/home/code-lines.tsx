import { highlight, type CodeLanguage } from "@/ui/highlight";
import { cx } from "@/ui/cx";
import motion from "./motion.module.css";

export interface CodeLinesProps {
  code: string;
  lang: CodeLanguage;
  /** Names the block for screen readers (it is focusable so a keyboard can scroll it). */
  label: string;
  /** Line numbers in a faint gutter, like an editor. */
  numbers?: boolean;
  /** A blinking text cursor after the last character (the SQL editor). Still under reduced motion. */
  cursor?: boolean;
  className?: string;
}

/**
 * Highlighted code for the inside of a product window: no frame, no title row, no copy button
 * (the window around it is the frame). The colours are the --syntax-* variables, so it follows the
 * theme it sits in. Long lines scroll sideways inside the block; nothing wraps.
 */
export async function CodeLines({ code, lang, label, numbers = false, cursor = false, className }: CodeLinesProps) {
  const lines = await highlight(code, lang);
  return (
    <pre
      tabIndex={0}
      role="group"
      aria-label={label}
      className={cx(
        "overflow-x-auto py-3 font-bf-mono text-body-sm text-foreground focus-visible:outline-offset-[-2px]",
        numbers ? "pl-2 pr-4" : "px-4",
        className,
      )}
    >
      <code className="block">
        {lines.map((line, i) => (
          <span key={i} className="flex min-h-[1lh]">
            {numbers ? (
              <span aria-hidden="true" className="w-8 shrink-0 select-none pr-3 text-right text-faint">
                {i + 1}
              </span>
            ) : null}
            <span className="whitespace-pre">
              {line.map((t, j) =>
                t.color || t.italic ? (
                  <span key={j} style={{ color: t.color, fontStyle: t.italic ? "italic" : undefined }}>
                    {t.content}
                  </span>
                ) : (
                  <span key={j}>{t.content}</span>
                ),
              )}
              {cursor && i === lines.length - 1 ? <span aria-hidden="true" className={cx(motion.cursor, "text-brand-text")} /> : null}
            </span>
          </span>
        ))}
      </code>
    </pre>
  );
}
