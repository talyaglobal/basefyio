import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";
import { cx } from "./cx";
import { FieldFrame, type FieldControlProps, type FieldProps } from "./field-frame";

export type { FieldControlProps, FieldProps };

/** A field whose "(required)" comes from the `ui.field` messages; the markup is in field-frame.tsx. */
export function Field(props: FieldProps) {
  const t = useTranslations("ui.field");
  return <FieldFrame {...props} requiredText={t("required")} />;
}

export interface FieldsetProps {
  /** The question the group answers, e.g. "Region". */
  legend: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A group of Radio or Checkbox controls under one question. */
export function Fieldset({ legend, hint, error, className, children }: FieldsetProps) {
  const id = useId();
  const describedBy = cx(hint ? `${id}-hint` : undefined, error ? `${id}-error` : undefined) || undefined;
  return (
    <fieldset className={cx("flex flex-col gap-2", className)} aria-describedby={describedBy}>
      <legend className="mb-1 text-body font-medium text-foreground">{legend}</legend>
      {hint ? (
        <p id={`${id}-hint`} className="-mt-2 text-body-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-body-sm text-danger-text">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
