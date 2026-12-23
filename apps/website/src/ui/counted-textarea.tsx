"use client";

import { useTranslations } from "next-intl";
import { useId, useState, type ChangeEvent, type ReactNode } from "react";
import { cx } from "./cx";
import { Textarea, type TextareaProps } from "./textarea";

export interface CountedTextareaProps extends Omit<TextareaProps, "minLength" | "maxLength"> {
  /** The fewest characters the answer needs (the counter says how many are still missing). */
  minLength?: number;
  /** The most characters allowed. The browser stops typing there; a pasted overflow is shown in danger. */
  maxLength: number;
}

/**
 * A Textarea with a live character counter under its right edge: "37 of at least 100" while the
 * answer is short, "1,240 / 2,000" once it is long enough. Controlled or uncontrolled, like the
 * native element. The counter is part of the control's description; it is not a live region (it
 * would talk over every keystroke): the reader hears it when they return to the field.
 */
export function CountedTextarea({ minLength, maxLength, value, defaultValue, onChange, className, ...rest }: CountedTextareaProps) {
  const t = useTranslations("ui.countedTextarea");
  const counterId = `${useId()}-count`;
  const controlled = value !== undefined;
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const length = (controlled ? String(value) : own).length;

  function change(event: ChangeEvent<HTMLTextAreaElement>) {
    if (!controlled) setOwn(event.target.value);
    onChange?.(event);
  }

  const short = minLength !== undefined && length < minLength;
  const over = length > maxLength;
  const hidden = (words: ReactNode) => <span className="sr-only">{words}</span>;

  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <Textarea
        {...rest}
        value={value}
        defaultValue={controlled ? undefined : defaultValue}
        onChange={change}
        minLength={minLength}
        maxLength={maxLength}
        aria-describedby={cx(rest["aria-describedby"], counterId)}
      />
      <p
        id={counterId}
        className={cx(
          "self-end text-body-sm tabular-nums",
          over ? "text-danger-text" : short ? "text-muted-foreground" : "text-faint",
        )}
      >
        {short ? t.rich("short", { count: length, min: minLength, hidden }) : t.rich("count", { count: length, max: maxLength, hidden })}
      </p>
    </div>
  );
}
