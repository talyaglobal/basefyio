import type { ReactNode } from "react";
import { SkipLink } from "@/ui/skip-link";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

/**
 * The page frame of the public site: the one header, the page's own content as <main>, the one
 * footer. Home, /pricing and every content page use it; the docs and the status page render the
 * same header and footer around their own layout.
 */
export function SiteShell({ children, onApex = true }: { children: ReactNode; onApex?: boolean }) {
  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <SiteHeader onApex={onApex} />
      <main id="main" className="flex-1">
        {children}
      </main>
      <SiteFooter onApex={onApex} />
    </div>
  );
}
