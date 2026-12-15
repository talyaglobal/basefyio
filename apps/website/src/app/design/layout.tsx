import type { Metadata } from "next";
import type { ReactNode } from "react";

/*
 * The design system specimen. The fonts come from the root layout.
 * Not in the sitemap, not linked, noindex; the docs and status hosts redirect /design to the
 * apex (src/middleware.ts), so it is served on the main host only.
 */

export const metadata: Metadata = {
  title: "Design system",
  description: "The tokens and components basefyio pages are built from, in the light and the dark theme.",
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
};

export default function DesignLayout({ children }: { children: ReactNode }) {
  return (
    <div className="bf-scope min-h-screen bg-background text-foreground">
      {children}
    </div>
  );
}
