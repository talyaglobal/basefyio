import { useId, type InputHTMLAttributes } from "react";
import { CONTROL_HEIGHT, controlClass, type ControlSize } from "./control-styles";
import { cx } from "./cx";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  /** sm 28px, md 32px (default), lg 40px. */
  size?: ControlSize;
  /** Mono text, for keys, IDs, URLs and other machine values. */
  mono?: boolean;
  /**
   * A fixed start the reader does not type ("github.com/", "https://"), shown inside the control on
   * the subtle ground and read out with the control's description. It is not part of the value:
   * the caller adds it back when it needs the full text.
   */
  prefixText?: string;
}

/** A single-line text control. Wrap it in Field for the label, hint and error. */
export function Input({ size = "md", mono = false, prefixText, className, type, ...rest }: InputProps) {
  const prefixId = `${useId()}-prefix`;
  if (!prefixText) {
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
  const describedBy = cx(prefixId, rest["aria-describedby"]);
  // The group draws the edge, the error edge and the focus ring; the input inside has none of its own.
  return (
    <div
      className={cx(
        "flex w-full min-w-0 items-stretch overflow-hidden rounded-[6px] border border-input bg-background transition-colors duration-fast",
        "has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring",
        "has-[[aria-invalid=true]]:border-danger has-[:disabled]:border-border-strong has-[:disabled]:bg-muted",
        CONTROL_HEIGHT[size],
        className,
      )}
    >
      <span
        id={prefixId}
        className="flex shrink-0 select-none items-center border-r border-border bg-subtle px-2.5 font-bf-mono text-body-sm text-muted-foreground"
      >
        <span className="sr-only">Starts with </span>
        {prefixText}
      </span>
      <input
        type={type ?? "text"}
        {...rest}
        aria-describedby={describedBy}
        className={cx(
          "h-full min-w-0 flex-1 bg-transparent px-2.5 text-prose text-foreground placeholder:text-faint sm:text-body",
          "focus-visible:outline-none disabled:cursor-not-allowed disabled:text-muted-foreground",
          mono && "font-bf-mono",
        )}
      />
    </div>
  );
}
