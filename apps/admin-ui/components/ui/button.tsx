// components/ui/button.tsx — one height scale shared with Input/Select (sm 32 · md 36 · lg 40)
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-body font-medium transition-colors ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
        outline: 'border border-input bg-card hover:bg-muted',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        destructive: 'bg-danger text-danger-foreground hover:bg-danger/90',
        'destructive-outline': 'border border-danger-border bg-card text-danger-text hover:bg-danger-subtle',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        sm: 'h-control-sm px-3 text-body-sm [&_svg]:size-3.5',
        default: 'h-control px-3.5',
        lg: 'h-control-lg px-4',
        icon: 'h-control w-control',
        'icon-sm': 'h-control-sm w-control-sm',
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

