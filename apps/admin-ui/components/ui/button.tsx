// components/ui/button.tsx — one height scale shared with Input/Select (xs 24 · sm 28 · md 32 · lg 40).
// Primary is the brand (cobalt) fill; hover and pressed use the brand-hover / brand-active tokens so the
// text keeps its contrast in both themes.
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-body-sm font-medium transition-[color,background-color,border-color,box-shadow] duration-fast ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-soft-sm hover:bg-brand-hover active:bg-brand-active',
        secondary: 'border border-transparent bg-muted text-foreground hover:bg-hover',
        outline: 'border border-border-strong bg-background text-foreground shadow-soft-sm hover:bg-hover',
        ghost: 'text-foreground hover:bg-hover',
        destructive: 'bg-danger text-danger-foreground shadow-soft-sm hover:bg-danger/90',
        'destructive-outline': 'border border-danger-border bg-background text-danger-text hover:bg-danger-subtle',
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

