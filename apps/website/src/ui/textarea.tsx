import type { TextareaHTMLAttributes } from "react";
import { controlClass } from "./control-styles";
import { cx } from "./cx";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Mono text, for SQL, JSON and other machine input. */
  mono?: boolean;
}

/** A multi-line text control. Grows vertically only. Wrap it in Field. */
export function Textarea({ mono = false, rows, className, ...rest }: TextareaProps) {
  return (
    <textarea
      rows={rows ?? 4}
      className={controlClass(
        cx("min-h-[5rem] resize-y py-1.5", mono && "font-bf-mono", "[&:read-only:not(:disabled)]:bg-subtle", className),
      )}
      {...rest}
    />
  );
}
