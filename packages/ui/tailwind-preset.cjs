// Tailwind 3.4 preset of @basefyio/ui.
//
// It only ADDS names: nothing here replaces a Tailwind default or a key that
// apps/website or apps/admin-ui already defines. The colours resolve through the
// variables of tokens-scoped.css (or tokens.css), so they only show the basefyio values
// inside .bf-scope until an app switches over.
'use strict';

const tokens = require('./tokens.json');

const c = (n) => `hsl(var(--${n}) / <alpha-value>)`;
const tone = (n) => ({
  DEFAULT: c(n),
  foreground: c(`${n}-foreground`),
  subtle: c(`${n}-subtle`),
  border: c(`${n}-border`),
  text: c(`${n}-text`),
});
const rem = (px) => `${px / 16}rem`;

const fontSize = {};
for (const [name, [size, lineHeight, fontWeight, letterSpacing]] of Object.entries(tokens.fontSize)) {
  const meta = { lineHeight: typeof lineHeight === 'string' ? lineHeight : rem(lineHeight) };
  if (fontWeight) meta.fontWeight = String(fontWeight);
  if (letterSpacing) meta.letterSpacing = letterSpacing;
  fontSize[name] = [typeof size === 'string' ? size : rem(size), meta];
}

const controls = {};
for (const [name, px] of Object.entries(tokens.controlHeight)) controls[name] = rem(px);

// Material roles: every md-* variable as `md-<role>` (bg-md-surface-container-low, text-md-on-surface, ...).
const md = {};
for (const name of Object.keys(tokens.variables)) {
  if (name.startsWith('md-')) md[name.slice(3)] = c(name);
}

const chart = {};
for (const name of Object.keys(tokens.variables)) {
  const m = /^chart-(\d+)$/.exec(name);
  if (m) chart[m[1]] = c(name);
}

/** @type {import('tailwindcss').Config} */
module.exports = {
  theme: {
    // Tailwind's own default (every colour), minus the new "subtle": apps/website already
    // has a box shadow called "subtle", and a colour of the same name would make its
    // `shadow-subtle` class also set a shadow colour.
    // "brand" is left out too: `shadow-brand` is the primary button's shadow, and a colour of the
    // same name would recolour every layer of it (the white inner highlight included).
    boxShadowColor: ({ theme }) => {
      // "md" (the Material roles) too: `shadow-md` is a shadow size.
      const { subtle, brand, md: _md, ...colors } = theme('colors');
      return colors;
    },
    extend: {
      colors: {
        subtle: c('subtle'),
        hover: c('hover'),
        active: c('active'),
        faint: c('faint'),
        link: c('link'),
        selected: c('selected'),
        'border-strong': c('border-strong'),
        success: tone('success'),
        warning: tone('warning'),
        danger: tone('danger'),
        info: tone('info'),
        neutral: tone('neutral'),
        // Brand identity: cobalt fill (primary buttons), its tints, the gold accent and the navy surface.
        brand: {
          DEFAULT: c('brand'),
          foreground: c('brand-foreground'),
          hover: c('brand-hover'),
          active: c('brand-active'),
          subtle: c('brand-subtle'),
          'subtle-strong': c('brand-subtle-strong'),
          border: c('brand-border'),
          text: c('brand-text'),
        },
        logo: c('logo'),
        gold: {
          DEFAULT: c('gold'),
          foreground: c('gold-foreground'),
          hover: c('gold-hover'),
          subtle: c('gold-subtle'),
          border: c('gold-border'),
          text: c('gold-text'),
        },
        'surface-navy': {
          DEFAULT: c('surface-navy'),
          foreground: c('surface-navy-foreground'),
          muted: c('surface-navy-muted'),
          accent: c('surface-navy-accent'),
          border: c('surface-navy-border'),
          hover: c('surface-navy-hover'),
        },
        syntax: {
          keyword: c('syntax-keyword'),
          string: c('syntax-string'),
          number: c('syntax-number'),
          function: c('syntax-function'),
          comment: c('syntax-comment'),
        },
        chart,
        md,
        // The stage: the one saturated cobalt panel per page, its text, grid lines and pills.
        stage: {
          DEFAULT: c('stage'),
          foreground: c('stage-foreground'),
          muted: c('stage-muted'),
          line: c('stage-line'),
          chip: c('stage-chip'),
        },
      },
      fontSize,
      height: controls,
      width: controls,
      // float: menus and popovers; soft / soft-sm: resting cards and buttons; raised, brand: crisp resting
      // card and primary button; window: product windows and the mega menu.
      boxShadow: {
        float: 'var(--shadow-float)',
        soft: 'var(--shadow-soft)',
        'soft-sm': 'var(--shadow-soft-sm)',
        raised: 'var(--shadow-raised)',
        brand: 'var(--shadow-brand)',
        window: 'var(--shadow-window)',
      },
      transitionTimingFunction: {
        'md-standard': 'var(--md-easing-standard)',
        'md-decelerate': 'var(--md-easing-emphasized-decelerate)',
      },
      transitionDuration: {
        fast: `${tokens.duration.fast}ms`,
        moderate: `${tokens.duration.moderate}ms`,
      },
      fontFamily: {
        'bf-sans': [`var(${tokens.font.sans.variable}, "${tokens.font.sans.family}")`, 'ui-sans-serif', 'system-ui', 'sans-serif'],
        'bf-display': [`var(${tokens.font.display.variable}, "${tokens.font.display.family}")`, 'ui-sans-serif', 'system-ui', 'sans-serif'],
        'bf-mono': [`var(${tokens.font.mono.variable}, "${tokens.font.mono.family}")`, 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
};
