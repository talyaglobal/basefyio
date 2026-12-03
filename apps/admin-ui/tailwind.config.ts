// tailwind.config.ts — basefyio design system v2
import type { Config } from 'tailwindcss';

const c = (n: string) => `hsl(var(--${n}) / <alpha-value>)`;
const tone = (n: string) => ({
  DEFAULT: c(n),
  foreground: c(`${n}-foreground`),
  subtle: c(`${n}-subtle`),
  border: c(`${n}-border`),
  text: c(`${n}-text`),
});

const config: Config = {
  darkMode: ['class'],
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        border: c('border'), input: c('input'), ring: c('ring'),
        background: c('background'), foreground: c('foreground'),
        primary: { DEFAULT: c('primary'), foreground: c('primary-foreground') },
        secondary: { DEFAULT: c('secondary'), foreground: c('secondary-foreground') },
        muted: { DEFAULT: c('muted'), foreground: c('muted-foreground') },
        accent: { DEFAULT: c('accent'), foreground: c('accent-foreground') },
        popover: { DEFAULT: c('popover'), foreground: c('popover-foreground') },
        card: { DEFAULT: c('card'), foreground: c('card-foreground') },
        success: tone('success'), warning: tone('warning'), danger: tone('danger'),
        info: tone('info'), neutral: tone('neutral'),
        destructive: tone('danger'),
      },
      borderRadius: {
        xs: 'calc(var(--radius) - 8px)', // 4  checkbox, kbd, cell tags
        sm: 'calc(var(--radius) - 6px)', // 6  badge, tooltip, menu item, segmented item
        md: 'calc(var(--radius) - 4px)', // 8  button, input, select, callout, toast
        lg: 'var(--radius)',             // 12 card, data-table frame, popover, menu
        xl: 'calc(var(--radius) + 4px)', // 16 dialog, sheet, command palette
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        caption: ['0.75rem', { lineHeight: '1rem', fontWeight: '500' }],          // 12 — floor
        'body-sm': ['0.8125rem', { lineHeight: '1.25rem' }],                      // 13
        body: ['0.875rem', { lineHeight: '1.25rem' }],                            // 14
        'title-sm': ['1rem', { lineHeight: '1.5rem', fontWeight: '600' }],        // 16
        title: ['1.25rem', { lineHeight: '1.75rem', fontWeight: '600', letterSpacing: '-0.01em' }],    // 20
        'title-lg': ['1.5rem', { lineHeight: '2rem', fontWeight: '600', letterSpacing: '-0.015em' }],  // 24
        display: ['1.875rem', { lineHeight: '2.25rem', fontWeight: '600', letterSpacing: '-0.02em' }], // 30
        'mono-xs': ['0.75rem', { lineHeight: '1rem' }],
        'mono-sm': ['0.8125rem', { lineHeight: '1.25rem' }],
        mono: ['0.875rem', { lineHeight: '1.375rem' }],
      },
      height: { 'control-sm': '2rem', control: '2.25rem', 'control-lg': '2.5rem' },
      width: { 'control-sm': '2rem', control: '2.25rem', 'control-lg': '2.5rem' },
      boxShadow: {
        sm: 'var(--shadow-sm)', md: 'var(--shadow-md)', lg: 'var(--shadow-lg)',
        glass: 'var(--glass-shadow)', 'glass-lg': 'var(--glass-shadow-lg)', // legacy
      },
      backgroundImage: { 'brand-gradient': 'var(--brand-gradient)', 'brand-subtle': 'var(--brand-gradient-subtle)' },
      backdropBlur: { xs: '4px', glass: 'var(--glass-blur)' },
      animation: {
        'fade-in': 'fadeIn 200ms ease forwards',
        'slide-up': 'slideUp 250ms cubic-bezier(0.16, 1, 0.3, 1) forwards',
      },
      keyframes: {
        fadeIn: { from: { opacity: '0' }, to: { opacity: '1' } },
        slideUp: { from: { opacity: '0', transform: 'translateY(12px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
      },
    },
  },
  plugins: [],
};
export default config;
