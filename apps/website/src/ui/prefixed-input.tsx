import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";
import { CONTROL_HEIGHT } from "./control-styles";
import { cx } from "./cx";
import type { InputProps } from "./input";

export interface PrefixedInputProps extends InputProps {
  /**
   * A fixed start the reader does not type ("github.com/", "https://"), shown inside the control on
   * the subtle ground and read out with the control's description. It is not part of the value:
   * the caller adds it back when it needs the full text.
   */
  prefixText: string;
}

/**
 * An Input with a fixed start. In a file of its own because it reads the catalog: Input is also in
 * the docs search, on every docs page, which should not load the message formatter for it.
 */
export function PrefixedInput({ size = "md", mono = false, prefixText, className, type, ...rest }: PrefixedInputProps) {
  const t = useTranslations("ui.input");
  const prefixId = `${useId()}-prefix`;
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
        {t.rich("prefix", { prefix: prefixText, hidden: (words: ReactNode) => <span className="sr-only">{words}</span> })}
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
