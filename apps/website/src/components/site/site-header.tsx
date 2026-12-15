import { cookies } from "next/headers";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Logo } from "@/ui/logo";
import { isBeta, RELEASE_LABEL } from "@/lib/release-stage";
import { MobileMenu } from "./mobile-menu";
import { NavLink } from "./nav-link";
import { siteNav } from "./nav";
import { ProductMenu } from "./product-menu";

/**
 * The dashboard writes `basefyio_logged_in` on the parent domain; `bf_logged_in` is the older
 * name of the same marker. Either one set to "1" means the visitor has a session there.
 */
const SIGNED_IN_MARKERS = ["bf_logged_in", "basefyio_logged_in"];

export interface SiteHeaderProps {
  /** False on the docs and status hosts, where links to the main site must be absolute. */
  onApex?: boolean;
  /** The docs use a wider frame (tree, text, "On this page"); the header lines up with it. */
  wide?: boolean;
}

/**
 * The one header of the public site (home, content pages, docs, status): 56px, sticky, a
 * hairline under it, no blur. Wordmark in the brand colour (with a neutral "Beta" label while the
 * release stage is beta), Product, Docs, Pricing, Changelog, Blog; on the right Sign in and the
 * one cobalt button.
 * A signed-in visitor sees only "Open dashboard" on the right.
 */
export async function SiteHeader({ onApex = true, wide = false }: SiteHeaderProps) {
  const nav = siteNav(onApex);
  const store = await cookies();
  const signedIn = SIGNED_IN_MARKERS.some((key) => store.get(key)?.value === "1");

  return (
    <header className={`sticky top-0 z-40 border-b border-border bg-background ${wide ? "print:hidden" : ""}`}>
      <div className={`relative mx-auto flex h-14 w-full items-center gap-4 px-6 ${wide ? "max-w-[88rem]" : "max-w-6xl"}`}>
        <NavLink href={nav.home} className="inline-flex shrink-0 items-center gap-2 rounded-[4px] text-foreground">
          <Logo height={20} title="basefyio home" className="text-logo" />
          {isBeta() ? (
            <Badge tone="neutral" className="capitalize">
              {RELEASE_LABEL}
            </Badge>
          ) : null}
        </NavLink>

        <nav aria-label="Site" className="hidden items-center gap-1 lg:flex">
          <ProductMenu platform={nav.product.platform} more={nav.product.more} />
          {nav.main.map((item) => (
            <NavLink
              key={item.label}
              href={item.href}
              className="inline-flex h-control items-center rounded-[6px] px-3 text-body font-medium text-foreground transition-colors duration-fast hover:bg-hover"
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {signedIn ? (
            <Button href={nav.dashboard.href} variant="primary">
              {nav.dashboard.label}
            </Button>
          ) : (
            <>
              <NavLink
                href={nav.signIn.href}
                className="hidden h-control items-center rounded-[6px] px-3 text-body font-medium text-foreground transition-colors duration-fast hover:bg-hover lg:inline-flex"
              >
                {nav.signIn.label}
              </NavLink>
              <Button href={nav.start.href} variant="primary">
                {nav.start.label}
              </Button>
            </>
          )}
          <div className="lg:hidden">
            <MobileMenu
              platform={nav.product.platform}
              more={nav.product.more}
              main={nav.main}
              signIn={signedIn ? null : nav.signIn}
            />
          </div>
        </div>
      </div>
    </header>
  );
}
