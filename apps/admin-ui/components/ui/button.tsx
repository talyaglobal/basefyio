// components/ui/button.tsx — one height scale shared with Input/Select (xs 24 · sm 28 · md 32 · lg 40).
// Material 3 buttons on our tokens: filled (cobalt), tonal (secondary container), outlined (3:1
// outline, cobalt label), text (cobalt label) and danger. No elevated variant and no resting shadow.
// Hover, focus and pressed are the state layer (`md-state`, app/globals.css): an 8 / 10 / 10%
// overlay of the label colour, plus a pointer ripple; the fill itself never changes per state.
// The older variant names stay and map onto the M3 ones, so no call site changes.
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const FILLED = 'md-state bg-md-primary text-md-on-primary';
const TONAL = 'md-state border border-transparent bg-md-secondary-container text-md-on-secondary-container';
const OUTLINED = 'md-state border border-md-outline bg-transparent text-brand-text';
const TEXT = 'md-state text-brand-text';
const DANGER = 'md-state bg-md-error text-md-on-error';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-body-sm font-medium transition-[color,background-color,border-color,box-shadow] duration-fast ease-md-standard ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        // Material 3 names.
        filled: FILLED,
        tonal: TONAL,
        outlined: OUTLINED,
        text: TEXT,
        danger: DANGER,
        // Existing names (every call site keeps working).
        default: FILLED,
        secondary: TONAL,
        outline: OUTLINED,
        /** Neutral text button in the ink colour (toolbars, icon buttons). */
        ghost: 'md-state text-foreground',
        destructive: DANGER,
        'destructive-outline': 'md-state border border-danger-border bg-transparent text-danger-text',
        link: 'h-auto px-0 text-link underline-offset-4 hover:underline',
      },
      size: {
        xs: 'h-control-xs px-2 text-caption [&_svg]:size-3.5',
        sm: 'h-control-sm px-2.5 [&_svg]:size-3.5',
        default: 'h-control px-3',
        lg: 'h-control-lg px-4 text-body',
        icon: 'h-control w-control',
        'icon-sm': 'h-control-sm w-control-sm [&_svg]:size-3.5',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Shows a spinner before the label, keeps the label, disables the button. */
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {asChild ? children : (<>
          {loading && <Loader2 className="animate-spin" aria-hidden />}
          {children}
        </>)}
      </Comp>
    );
  },
);
Button.displayName = 'Button';

