import { LocaleAnchor, LocaleLink } from "./locale-link";
import type { LucideIcon } from "lucide-react";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { externalLinkProps } from "@/lib/external-link";
import { cx } from "./cx";

/**
 * primary:       brand (cobalt) fill with the brand shadow (a hairline highlight on top, a short
 *                cast below). At most one per view: it is the one thing the page asks for.
 * secondary:     page ground, decorative edge, resting shadow. Every other action.
 * ghost:         no edge, no fill until hover. For toolbars and low-weight actions.
 * destructive:   danger fill, only for the confirming step of an irreversible action.
 * inverse:       on the stage only: light fill, cobalt label. The stage's primary action.
 * inverse-ghost: on the stage only: transparent, light label, a stage-line edge.
 *
 * Hover changes colour, edge and shadow only; nothing moves.
 */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive" | "inverse" | "inverse-ghost";
/** sm 28px, md 32px (default), lg 40px, xl 48px (the closing call to action only). */
export type ButtonSize = "sm" | "md" | "lg" | "xl";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-foreground shadow-brand hover:bg-brand-hover active:bg-brand-active",
  secondary:
    "border border-border-strong bg-background text-foreground shadow-raised hover:border-faint/60 hover:bg-subtle active:bg-hover",
  ghost: "text-foreground hover:bg-hover active:bg-active",
  destructive: "bg-danger text-danger-foreground hover:bg-danger/85 active:bg-danger/75",
  inverse: "bg-stage-foreground text-stage shadow-raised hover:bg-stage-foreground/90 active:bg-stage-foreground/80",
  "inverse-ghost":
    "border border-stage-muted/40 text-stage-foreground hover:border-stage-muted/70 hover:bg-stage-chip/60 active:bg-stage-chip",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "h-control-sm gap-1.5 px-2.5 text-body-sm",
  md: "h-control gap-2 px-3 text-body",
  lg: "h-control-lg gap-2 px-4 text-prose",
  xl: "h-12 gap-2 px-5 text-prose",
};

/** The class string of a button, for the rare element that must look like one without being a Button. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", className?: string): string {
  return cx(
    "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-[10px] font-medium transition-[color,background-color,border-color,box-shadow] duration-fast ease-site",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
    VARIANT[variant],
    SIZE[size],
    className,
  );
}

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A lucide icon, drawn at 16px with a 1.5 stroke before the label. */
  icon?: LucideIcon;
  /** A lucide icon after the label (an arrow for "next", a chevron for a menu). */
  iconEnd?: LucideIcon;
  children: ReactNode;
}

export interface ButtonAsButtonProps extends CommonProps, Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  href?: undefined;
}

export interface ButtonAsLinkProps extends CommonProps, Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children" | "href"> {
  /** Renders an anchor instead of a button. Paths starting with "/" go through next/link. */
  href: string;
  /** A link cannot be disabled; this removes the href and sets aria-disabled. */
  disabled?: boolean;
}

export type ButtonProps = ButtonAsButtonProps | ButtonAsLinkProps;

function Icon({ icon: I }: { icon: LucideIcon }) {
  return <I aria-hidden="true" size={16} strokeWidth={1.5} className="shrink-0" />;
}

export function Button(props: ButtonProps) {
  if (props.href !== undefined) {
    const { href, variant, size, icon, iconEnd, disabled, className, children, ...rest } = props;
    const cls = buttonClass(variant ?? "secondary", size ?? "md", className);
    const inner = (
      <>
        {icon ? <Icon icon={icon} /> : null}
        {children}
        {iconEnd ? <Icon icon={iconEnd} /> : null}
      </>
    );
    if (disabled) {
      return (
        <a role="link" aria-disabled="true" className={cls} {...rest}>
          {inner}
        </a>
      );
    }
    if (href.startsWith("/") && !href.startsWith("//")) {
      return (
        <LocaleLink href={href} className={cls} {...rest}>
          {inner}
        </LocaleLink>
      );
    }
    return (
      <LocaleAnchor href={href} className={cls} {...externalLinkProps(href)} {...rest}>
        {inner}
      </LocaleAnchor>
    );
  }

  const { variant, size, icon, iconEnd, className, children, type, ...rest } = props;
  return (
    <button type={type ?? "button"} className={buttonClass(variant ?? "secondary", size ?? "md", className)} {...rest}>
      {icon ? <Icon icon={icon} /> : null}
      {children}
      {iconEnd ? <Icon icon={iconEnd} /> : null}
    </button>
  );
}
