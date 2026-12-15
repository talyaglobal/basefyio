import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface TextButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children: ReactNode;
}

/**
 * A button with no look of its own: it takes the class of whatever it stands in for (a footer
 * link that runs an action, a dismiss mark). Use Button for anything that should look like a button.
 */
export function TextButton({ type, children, ...rest }: TextButtonProps) {
  return (
    <button type={type ?? "button"} {...rest}>
      {children}
    </button>
  );
}
