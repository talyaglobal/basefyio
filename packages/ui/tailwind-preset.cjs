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
  const meta = { lineHeight: rem(lineHeight) };
  if (fontWeight) meta.fontWeight = String(fontWeight);
  if (letterSpacing) meta.letterSpacing = letterSpacing;
  fontSize[name] = [rem(size), meta];
}

const controls = {};
for (const [name, px] of Object.entries(tokens.controlHeight)) controls[name] = rem(px);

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
    boxShadowColor: ({ theme }) => {
      const { subtle, ...colors } = theme('colors');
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
        syntax: {
          keyword: c('syntax-keyword'),
          string: c('syntax-string'),
          number: c('syntax-number'),
          function: c('syntax-function'),
          comment: c('syntax-comment'),
        },
        chart,
      },
      fontSize,
      height: controls,
      width: controls,
      boxShadow: { float: 'var(--shadow-float)' },
      transitionDuration: {
        fast: `${tokens.duration.fast}ms`,
        moderate: `${tokens.duration.moderate}ms`,
      },
      fontFamily: {
        'bf-sans': [`var(${tokens.font.sans.variable}, "${tokens.font.sans.family}")`, 'ui-sans-serif', 'system-ui', 'sans-serif'],
        'bf-mono': [`var(${tokens.font.mono.variable}, "${tokens.font.mono.family}")`, 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
};
