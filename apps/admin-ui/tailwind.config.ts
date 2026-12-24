// tailwind.config.ts — basefyio dashboard. Names come from @basefyio/ui (the preset adds the
// tones, the named type scale, control heights 24/28/32/40, shadow-float, link, selected, ...);
// the values live in packages/ui/tokens.json and app/globals.css imports them.
import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';
import uiPreset from '@basefyio/ui/tailwind-preset';

const c = (n: string) => `hsl(var(--${n}) / <alpha-value>)`;
const tone = (n: string) => ({
  DEFAULT: c(n),
  foreground: c(`${n}-foreground`),
  subtle: c(`${n}-subtle`),
  border: c(`${n}-border`),
  text: c(`${n}-text`),
});

const config: Config = {
  presets: [uiPreset],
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
      // --radius is 12px (tokens.css). Scale 4 / 6 / 8 / 12; nothing larger: xl and up fall back to 12.
      borderRadius: {
        xs: 'calc(var(--radius) - 8px)', // 4  badge, checkbox, kbd, cell tags
        sm: 'calc(var(--radius) - 6px)', // 6  controls: button, input, select, menu item
        md: 'calc(var(--radius) - 4px)', // 8  panel, card, code, callout, toast
        lg: 'var(--radius)',             // 12 dialog, sheet, command palette
        xl: 'var(--radius)',
        '2xl': 'var(--radius)',
        '3xl': 'var(--radius)',
      },
      // The design system families (root layout, next/font/local from packages/ui).
      fontFamily: {
        sans: ['var(--font-bf-sans)', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['var(--font-bf-display)', 'Manrope', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-bf-mono)', 'Source Code Pro', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        // Dashboard base text is 13/20: text-sm (used across older screens) follows it.
        sm: ['0.8125rem', { lineHeight: '1.25rem' }],
        caption: ['0.75rem', { lineHeight: '1rem', fontWeight: '500' }],          // 12 — floor
        'body-sm': ['0.8125rem', { lineHeight: '1.25rem' }],                      // 13
        body: ['0.875rem', { lineHeight: '1.25rem' }],                            // 14
        'title-sm': ['1rem', { lineHeight: '1.5rem', fontWeight: '600' }],        // 16
        title: ['1.25rem', { lineHeight: '1.75rem', fontWeight: '600' }],                             // 20 page title
        'title-lg': ['1.5rem', { lineHeight: '2rem', fontWeight: '600', letterSpacing: '-0.01em' }],  // 24
        display: ['1.75rem', { lineHeight: '2.125rem', fontWeight: '600', letterSpacing: '-0.02em' }], // 28
        'mono-xs': ['0.75rem', { lineHeight: '1rem' }],
        'mono-sm': ['0.8125rem', { lineHeight: '1.25rem' }],
        mono: ['0.875rem', { lineHeight: '1.375rem' }],
      },
      // Control heights (24 / 28 / 32 / 40) come from the preset: h-control-xs|control-sm|control|control-lg.
      // One shadow, for floating layers only (shadow-float). Older names: resting ones draw nothing,
      // the large ones (menus, dialogs) resolve to the float shadow.
      boxShadow: {
        DEFAULT: 'none', sm: 'none', md: 'none',
        lg: 'var(--shadow-float)', xl: 'var(--shadow-float)', '2xl': 'var(--shadow-float)',
        glass: 'none', 'glass-lg': 'var(--shadow-float)', // legacy
      },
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
  plugins: [
    // `mig:` — the migration screen's fixed-height three-pane layout (splitters) only when the viewport can
    // hold the source fields without scrolling; shorter or narrower windows stack the panes and the dialog
    // scrolls. A variant, never an entry under `screens`: one screen given as an object (raw, min/max) makes
    // Tailwind drop every `max-*` variant, and the phone layout of the project pages is built on `max-md:`.
    // Plugin variants are written before the screen variants, so the `html` in front gives a `mig:` rule the
    // weight to win over `sm:`/`md:`/`lg:` rules on the same element, as it did when it was the last screen.
    plugin(({ addVariant }) => addVariant('mig', '@media (min-width: 1200px) and (min-height: 720px) { html & }')),
    // `wide:` / `wider:` — a list with room for its columns. They ask the container (an ancestor with
    // `[container-type:inline-size]`), not the window: the menus and side panels take a changing share of it.
    plugin(({ addVariant }) => {
      addVariant('wide', '@container (min-width: 44rem)');
      addVariant('wider', '@container (min-width: 56rem)');
    }),
  ],
};
export default config;
