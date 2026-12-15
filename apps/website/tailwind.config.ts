import type { Config } from "tailwindcss";
import typography from "@tailwindcss/typography";
import uiPreset from "@basefyio/ui/tailwind-preset";

const config: Config = {
  // Adds the basefyio token names (new names only; nothing below is overridden).
  presets: [uiPreset],
  darkMode: ["class"],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    // The primitives (src/ui).
    "./src/ui/**/*.{ts,tsx}",
    "./src/content/**/*.{md,mdx}",
  ],
  theme: {
    extend: {
      // The design system families (root layout, next/font): old classes such as font-sans and
      // font-mono resolve to them too.
      fontFamily: {
        sans: ["var(--font-bf-sans)", "Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["var(--font-bf-display)", "Manrope", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-bf-mono)", "Source Code Pro", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      // Motion (marketing v3, plan 3.6): 110ms hover (duration-fast, preset), 160ms menus, 200ms panel
      // morph and accordions, all on one ease-out curve.
      transitionDuration: {
        menu: "160ms",
        panel: "200ms",
      },
      transitionTimingFunction: {
        site: "cubic-bezier(0.33, 1, 0.68, 1)",
      },
      borderRadius: {
        // Cards 12px, controls and tags 10px (owner decision); independent of the shared --radius token.
        lg: "12px",
        md: "12px",
        sm: "10px",
      },
    },
  },
  plugins: [typography],
};
export default config;
