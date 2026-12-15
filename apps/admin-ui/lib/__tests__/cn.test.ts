import { describe, expect, it } from 'vitest';
import { buttonVariants } from '../../components/ui/button';
import { cn } from '../utils';

// Regression: tailwind-merge did not know the design system's own font-size utilities, read `text-body-sm` as a
// text colour and dropped `text-primary-foreground` / `text-danger-foreground` from every `size="sm"` filled
// button, so Accept and Delete showed dark text on a dark background.
describe('cn keeps the text colour next to a design-system font size', () => {
  it('keeps both the foreground colour and the size', () => {
    expect(cn('bg-danger text-danger-foreground', 'h-control-sm px-3 text-body-sm')).toBe(
      'bg-danger text-danger-foreground h-control-sm px-3 text-body-sm',
    );
    expect(cn('bg-primary text-primary-foreground text-body')).toContain('text-primary-foreground');
  });

  it('knows the Material type roles are sizes, not colours', () => {
    expect(cn('text-md-on-surface', 'text-md-label-small')).toBe('text-md-on-surface text-md-label-small');
    expect(cn('text-md-body-small', 'text-md-title-large')).toBe('text-md-title-large');
  });

  it('still lets a later class override an earlier one of the same kind', () => {
    expect(cn('text-body', 'text-body-sm')).toBe('text-body-sm');
    expect(cn('bg-danger text-danger-foreground', 'text-white')).toContain('text-white');
    expect(cn('bg-danger text-danger-foreground', 'text-white')).not.toContain('text-danger-foreground');
    expect(cn('h-control-sm', 'h-8')).toBe('h-8');
  });
});

describe('every button variant and size keeps a readable text colour', () => {
  const FILLED = {
    default: 'text-md-on-primary',
    filled: 'text-md-on-primary',
    secondary: 'text-md-on-secondary-container',
    tonal: 'text-md-on-secondary-container',
    outline: 'text-brand-text',
    outlined: 'text-brand-text',
    text: 'text-brand-text',
    ghost: 'text-foreground',
    destructive: 'text-md-on-error',
    danger: 'text-md-on-error',
    'destructive-outline': 'text-danger-text',
    link: 'text-link',
  } as const;
  const SIZES = ['xs', 'sm', 'default', 'lg', 'icon', 'icon-sm'] as const;

  for (const [variant, colour] of Object.entries(FILLED)) {
    for (const size of SIZES) {
      it(`${variant} / ${size}`, () => {
        const classes = cn(buttonVariants({ variant: variant as keyof typeof FILLED, size }));
        expect(classes.split(' ')).toContain(colour);
        // Every M3 variant but the link carries the state layer.
        if (variant !== 'link') expect(classes.split(' ')).toContain('md-state');
      });
    }
  }
});
