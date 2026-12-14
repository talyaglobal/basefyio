import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";

/*
 * The design system specimen. It is the only route that loads the new fonts in this phase:
 * next/font preloads them on the routes under this layout and nowhere else.
 * Not in the sitemap, not linked, noindex; the docs and status hosts redirect /design to the
 * apex (src/middleware.ts), so it is served on the main host only.
 */

// next/font/local names the @font-face family after the constant unless a font-family
// declaration is given; both carry the real names, so devtools shows "Schibsted Grotesk" and
// "JetBrains Mono" (the same names fonts.css and the base.css fallback use).
const SchibstedGrotesk = localFont({
  src: [
    { path: "../../../node_modules/@basefyio/ui/fonts/SchibstedGrotesk-Variable.woff2", weight: "400 700", style: "normal" },
    { path: "../../../node_modules/@basefyio/ui/fonts/SchibstedGrotesk-Italic-Variable.woff2", weight: "400 700", style: "italic" },
  ],
  declarations: [{ prop: "font-family", value: "'Schibsted Grotesk'" }],
  variable: "--font-bf-sans",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const JetBrainsMono = localFont({
  src: [
    { path: "../../../node_modules/@basefyio/ui/fonts/JetBrainsMono-Variable.woff2", weight: "400 700", style: "normal" },
    { path: "../../../node_modules/@basefyio/ui/fonts/JetBrainsMono-Italic-Variable.woff2", weight: "400 700", style: "italic" },
  ],
  declarations: [{ prop: "font-family", value: "'JetBrains Mono'" }],
  variable: "--font-bf-mono",
  display: "swap",
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

export const metadata: Metadata = {
  title: "Design system",
  description: "The tokens and components basefyio pages are built from, in the light and the dark theme.",
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
};

export default function DesignLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`${SchibstedGrotesk.variable} ${JetBrainsMono.variable} bf-scope min-h-screen bg-background text-foreground`}>
      {children}
    </div>
  );
}
