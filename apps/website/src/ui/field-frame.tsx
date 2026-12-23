import { useId, type ReactNode } from "react";
import { cx } from "./cx";

/** The attributes Field hands to its control. Spread them onto Input, Textarea or Select. */
export interface FieldControlProps {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
  required: boolean | undefined;
}

export interface FieldProps {
  label: ReactNode;
  /** One sentence under the label: what the value is for, or its format. */
  hint?: ReactNode;
  /** What is wrong and how to fix it. Turns the control edge to danger and is announced with it. */
  error?: ReactNode;
  required?: boolean;
  /** Use an id of your own (for a label elsewhere on the page); otherwise one is generated. */
  id?: string;
  className?: string;
  /** Render the control with the wiring: <Field label="Name">{(p) => <Input {...p} />}</Field>. */
  children: (control: FieldControlProps) => ReactNode;
}

/**
 * `Field` with the word for "required" as a prop and no message lookup: a client component that uses it
 * does not load the message formatter.
 *
 * Label, hint and error for one text control, wired with for/id and aria-describedby. The hint
 * sits between the label and the control; the error under the control replaces nothing, so the
 * reader keeps the hint while fixing the value.
 */
export function FieldFrame({ label, hint, error, required, id, className, children, requiredText }: FieldProps & { requiredText: string }) {
  const auto = useId();
  const controlId = id ?? `${auto}-control`;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;
  const describedBy = cx(hint ? hintId : undefined, error ? errorId : undefined) || undefined;

  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={controlId} className="text-body font-medium text-foreground">
        {label}
        {required ? <span className="font-normal text-muted-foreground"> {requiredText}</span> : null}
      </label>
      {hint ? (
        <p id={hintId} className="-mt-1 text-body-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {children({ id: controlId, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined, required })}
      {error ? (
        <p id={errorId} className="text-body-sm text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}
