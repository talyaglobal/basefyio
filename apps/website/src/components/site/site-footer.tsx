import { CookieSettingsButton } from "@/components/cookie-settings-button";
import { MarketingFeedback } from "@/components/marketing-feedback";
import { RegionalPrivacyLink } from "@/components/regional-privacy-link";
import { getAppPortalUrl } from "@/lib/site-url";
import { Logo } from "@/ui/logo";
import { GITHUB_URL, REGION_LINE, siteNav } from "./nav";
import { NavLink } from "./nav-link";
import { ThemeSelect } from "./theme-select";

const itemClass = "text-body text-muted-foreground transition-colors duration-fast hover:text-foreground";

export interface SiteFooterProps {
  onApex?: boolean;
}

/**
 * The one footer, on the navy brand surface (the band-navy token remap): the wordmark with the
 * one-line definition and a gold rule, four columns of plain links (Product, Developers, Company,
 * Legal) under gold titles, then the document line (version, licences, region) and the theme
 * control. The version is the build's own release number (package.json), linked to the changelog.
 */
export function SiteFooter({ onApex = true }: SiteFooterProps) {
  const nav = siteNav(onApex);
  const version = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  const columns = nav.footer;
  // Route handlers, not pages: plain anchors (next/link would try to prefetch them as pages).
  const apexRoot = nav.home.replace(/\/$/, "");

  return (
    <footer className="band-navy">
      <div className="mx-auto w-full max-w-6xl px-6 pb-10 pt-14 md:pt-16">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4 lg:grid-cols-6">
          <div className="col-span-2 flex flex-col gap-4 md:col-span-4 lg:col-span-2 lg:pr-8">
            <NavLink href={nav.home} className="inline-flex w-fit rounded-[4px] text-foreground" aria-label="basefyio home">
              <Logo height={24} title="" className="text-logo" />
            </NavLink>
            <span aria-hidden="true" className="block h-1 w-10 rounded-[2px] bg-gold" />
            <p className="max-w-xs text-body text-muted-foreground">
              Every project gets its own SQL database, with auth, storage, realtime and vector search on top.
            </p>
          </div>
          {columns.map((col) => (
            <nav key={col.title} aria-label={col.title}>
              <p className="text-body-sm font-medium text-gold">{col.title}</p>
              <ul className="mt-3 flex flex-col gap-2">
                {col.items.map((item) => (
                  <li key={item.label}>
                    <NavLink href={item.href} className={itemClass}>
                      {item.label}
                    </NavLink>
                  </li>
                ))}
                {col.title === "Company" ? (
                  <li>
                    <MarketingFeedback appUrl={getAppPortalUrl()} className={itemClass} />
                  </li>
                ) : null}
                {col.title === "Legal" ? (
                  <>
                    <li>
                      <RegionalPrivacyLink className={itemClass} />
                    </li>
                    <li>
                      <CookieSettingsButton className={itemClass} />
                    </li>
                  </>
                ) : null}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-12 flex flex-col gap-4 border-t border-border pt-6 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-2">
            <p className="text-body-sm text-muted-foreground">
              {version ? (
                <>
                  <NavLink href={nav.changelog} className="underline-offset-[3px] hover:underline">
                    v{version}
                  </NavLink>
                  <span aria-hidden="true"> · </span>
                </>
              ) : null}
              <NavLink href={`${GITHUB_URL}/blob/main/COPYRIGHT.md`} className="underline-offset-[3px] hover:underline">
                server AGPL-3.0, clients MIT
              </NavLink>
              <span aria-hidden="true"> · </span>
              <span className="whitespace-nowrap">{REGION_LINE}</span>
              <span aria-hidden="true"> · </span>
              <a href={`${apexRoot}/llms.txt`} className="underline-offset-[3px] hover:underline">
                llms.txt
              </a>
              <span aria-hidden="true"> · </span>
              <a href={`${apexRoot}/feed.xml`} className="underline-offset-[3px] hover:underline">
                RSS
              </a>
            </p>
          </div>
          <ThemeSelect />
        </div>
      </div>
    </footer>
  );
}
