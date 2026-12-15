import type { ReactNode } from "react";
import { SkipLink } from "@/ui/skip-link";
import { ClosingBand } from "@/components/site/closing-band";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export interface SiteShellProps {
  children: ReactNode;
  /** False on the docs and status hosts, where links to the main site must be absolute. */
  onApex?: boolean;
  /**
   * The closing band (the stage with "Start with one project") at the end of <main>, above the
   * footer. On by default; pages with their own ending (careers, 404) pass false.
   */
  closing?: boolean;
  /** Published job postings, for the "Hiring" label beside Careers in the menu and footer. */
  openRoles?: number;
}

/**
 * The page frame of the public site: the one header, the page's own content as <main> (ending
 * with the closing band), the one footer. Home, /pricing and every content page use it; the docs
 * render the same header and footer around their own layout.
 */
export function SiteShell({ children, onApex = true, closing = true, openRoles = 0 }: SiteShellProps) {
  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <SiteHeader onApex={onApex} openRoles={openRoles} />
      <main id="main" className="flex-1">
        {children}
        {closing ? <ClosingBand onApex={onApex} /> : null}
      </main>
      <SiteFooter onApex={onApex} openRoles={openRoles} />
    </div>
  );
}
