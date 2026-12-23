import type { InputHTMLAttributes } from "react";
import { CONTROL_HEIGHT, controlClass, type ControlSize } from "./control-styles";
import { cx } from "./cx";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  /** sm 28px, md 32px (default), lg 40px. */
  size?: ControlSize;
  /** Mono text, for keys, IDs, URLs and other machine values. */
  mono?: boolean;
}

/**
 * A single-line text control. Wrap it in Field for the label, hint and error. With a fixed start
 * the reader does not type ("https://"), use PrefixedInput.
 */
export function Input({ size = "md", mono = false, className, type, ...rest }: InputProps) {
  return (
    <input
      type={type ?? "text"}
      className={controlClass(
        cx(CONTROL_HEIGHT[size], mono && "font-bf-mono", "[&:read-only:not(:disabled)]:bg-subtle", className),
      )}
      {...rest}
    />
  );
}
