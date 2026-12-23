"use client";

import { CircleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MouseEvent, Ref } from "react";
import { cx } from "./cx";

export interface FormError {
  /** The id of the control to fix (the Field's control id). */
  id: string;
  /** What is wrong and how to fix it, the same words as the field's own error. */
  message: string;
}

export interface ErrorSummaryProps {
  errors: FormError[];
  /** Default: "Fix 1 field to continue" / "Fix 3 fields to continue". */
  title?: string;
  /** The caller focuses the summary after a failed submit, so the list is read out at once. */
  ref?: Ref<HTMLDivElement>;
  className?: string;
}

/**
 * The list of a form's errors at the top of the form, after a submit that did not pass. Each line
 * links to its field and moves focus into it. Renders nothing when there are no errors. Focus it
 * (it takes focus programmatically) after the failed submit; it is also an alert region.
 */
export function ErrorSummary({ errors, title, ref, className }: ErrorSummaryProps) {
  const t = useTranslations("ui.errorSummary");
  if (errors.length === 0) return null;
  const heading = title ?? t("title", { count: errors.length });

  function go(event: MouseEvent<HTMLAnchorElement>, id: string) {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className={cx("flex gap-3 rounded-[8px] border border-danger-border bg-danger-subtle p-4 text-danger-text", className)}
    >
      <CircleAlert aria-hidden="true" size={20} strokeWidth={1.5} className="mt-px shrink-0" />
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-body font-semibold">{heading}</p>
        <ul className="flex flex-col gap-1 text-body">
          {errors.map((error) => (
            <li key={error.id}>
              <a
                href={`#${error.id}`}
                onClick={(event) => go(event, error.id)}
                className="underline decoration-danger-text/40 underline-offset-2 hover:decoration-danger-text"
              >
                {error.message}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
