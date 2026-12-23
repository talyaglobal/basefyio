import { getLocale, getTranslations } from "next-intl/server";
import { Badge } from "@/ui/badge";
import { externalLinkProps } from "@/lib/external-link";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { GithubMark } from "@/ui/glyph";
import { TypedLogo } from "@/ui/typed-logo";
import { isBeta } from "@/lib/release-stage";
import { DesktopNav } from "./desktop-nav";
import { HeaderFrame } from "./header-frame";
import { languageOption } from "./language-option";
import { LanguageSwitcher } from "./language-switcher";
import { MobileMenu } from "./mobile-menu";
import { NavLink } from "./nav-link";
import { SELF_HOST_COMMAND, siteNav, translateNav } from "./nav";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale } from "@/lib/i18n/server";
import { getShellRelease, getShellStatus, isSignedIn } from "./shell-data";

export interface SiteHeaderProps {
  /** False on the docs and status hosts, where links to the main site must be absolute. */
  onApex?: boolean;
  /**
   * The docs use a wider frame (tree, text, "On this page"); the header lines up with it and
   * keeps 56px, because the docs bar is pinned right under it (top-14).
   */
  wide?: boolean;
  /** Published job postings. Above zero, Careers carries a gold "Hiring" label. */
  openRoles?: number;
}

/**
 * The one header of the public site (home, content pages, docs, status): 64px from lg (56px
 * below, and on the docs), sticky, solid, with a hairline that appears once the page scrolls.
 * Wordmark (with a release-stage label only when the stage is explicitly beta), the menus (Product, Developers, Pricing,
 * Company), then GitHub, Docs, Sign in and the one cobalt button. A signed-in visitor sees
 * "Dashboard" instead of Sign in and Start a project.
 *
 * The Product menu's release card and the Status dot are read live; when the changelog or the
 * status summary does not answer, the card turns into the self-hosting command and the dot is left out.
 */
export async function SiteHeader({ onApex = true, wide = false, openRoles = 0 }: SiteHeaderProps) {
  const [t, navT, desktopT, mobileT, languageT, locale, { enabled }] = await Promise.all([
    getTranslations("shell"),
    getTranslations("shell.nav"),
    getTranslations("shell.desktopNav"),
    getTranslations("shell.mobileMenu"),
    getTranslations("language"),
    getLocale(),
    getSiteLocale(),
  ]);
  const nav = translateNav(siteNav(onApex), navT);
  const [signedIn, release, status] = await Promise.all([isSignedIn(), getShellRelease(nav.changelog), getShellStatus()]);
  const homeLink = t("homeLink");
  const main = navT("main");
  const hiring = t("hiring");
  const product = navT("groups.product");
  const developers = navT("groups.developers");
  const company = navT("groups.company");
  const selfHostHref = nav.developers.run.find((e) => e.glyph === "self-hosting")?.href ?? nav.docs.href;
  const primary = signedIn ? nav.dashboard : nav.start;
  // Only where there is something to choose between, like the footer's menu.
  const languages =
    enabled.length > 1
      ? { current: languageOption(locale), options: enabled.map(languageOption), label: languageT("label"), menuLabel: languageT("menu") }
      : null;
  const divider = (
    <span aria-hidden="true" className="mx-3 hidden h-5 w-px bg-border lg:block group-data-[fit=tight]/header:mx-1.5 group-data-[fit=compact]/header:hidden" />
  );

  return (
    <HeaderFrame className={wide ? "print:hidden" : undefined}>
      <div
        data-header-row
        className={cx("relative mx-auto flex h-14 w-full items-center gap-6 px-6 group-data-[fit]/header:gap-3", wide ? "max-w-[88rem]" : "max-w-6xl lg:h-16")}
      >
        <NavLink href={nav.home} className="inline-flex shrink-0 items-center gap-2.5 rounded-[6px] text-foreground">
          <TypedLogo
            height={20}
            title={homeLink}
            className="text-logo"
            trailing={
              isBeta() ? (
                <Badge tone="brand" shape="pill" className="h-4 px-1.5 capitalize">
                  {t("beta")}
                </Badge>
              ) : undefined
            }
          />
        </NavLink>

        <DesktopNav
          text={{
            main,
            product,
            developers,
            company,
            hiring,
            platform: desktopT("platform"),
            buildMore: desktopT("buildMore"),
            explore: desktopT("explore"),
            build: desktopT("build"),
            run: desktopT("run"),
            learn: desktopT("learn"),
            latestRelease: desktopT("latestRelease"),
            readChangelog: desktopT("readChangelog"),
            selfHostTitle: desktopT("selfHostTitle"),
            selfHostWhere: desktopT("selfHostWhere"),
            selfHostGuide: desktopT("selfHostGuide"),
          }}
          nav={{
            product: nav.product,
            developers: nav.developers,
            company: nav.company,
            pricing: nav.pricing,
            careers: nav.careers,
          }}
          release={release}
          releaseDate={release ? formatDate(release.date, locale, "short") : null}
          status={status}
          openRoles={openRoles}
          selfHostCommand={SELF_HOST_COMMAND}
          selfHostHref={selfHostHref}
        />

        <div className="ml-auto flex items-center">
          <a
            href={nav.github.href}
            {...externalLinkProps(nav.github.href)}
            className="hidden size-9 items-center justify-center rounded-[10px] text-muted-foreground transition-colors duration-fast ease-site hover:bg-hover hover:text-foreground lg:inline-flex group-data-[fit=compact]/header:hidden"
          >
            <GithubMark size={20} title={t("header.github")} />
          </a>
          <NavLink
            href={nav.docs.href}
            className="ml-1 hidden h-9 items-center whitespace-nowrap rounded-[10px] px-3 group-data-[fit=tight]/header:px-2 group-data-[fit=compact]/header:hidden text-body font-medium text-muted-foreground transition-colors duration-fast ease-site hover:bg-hover hover:text-foreground lg:inline-flex"
          >
            {nav.docs.label}
          </NavLink>
          {/* The language button shares the divider's place among the row's children: with one language the
              tree, and so every generated id after it, is the same as without the button. */}
          {languages ? (
            <>
              <LanguageSwitcher compact {...languages} />
              {divider}
            </>
          ) : (
            divider
          )}
          {signedIn ? null : (
            <NavLink
              href={nav.signIn.href}
              className="mr-2 hidden h-9 items-center whitespace-nowrap rounded-[10px] px-3 group-data-[fit=tight]/header:px-2 group-data-[fit=compact]/header:hidden text-body font-medium text-foreground transition-colors duration-fast ease-site hover:bg-hover lg:inline-flex"
            >
              {nav.signIn.label}
            </NavLink>
          )}
          <Button href={primary.href} variant="primary" className="hidden sm:inline-flex">
            {primary.label}
          </Button>
          <div className="ml-2 lg:hidden group-data-[fit=compact]/header:block">
            <MobileMenu
              text={{ open: mobileT("open"), title: mobileT("title"), close: mobileT("close"), main, homeLink, hiring }}
              home={nav.home}
              sections={[
                { kind: "group", id: "product", title: product, items: [...nav.product.platform, ...nav.product.more] },
                {
                  kind: "group",
                  id: "developers",
                  title: developers,
                  items: [...nav.developers.build, ...nav.developers.run, ...nav.developers.learn],
                },
                { kind: "link", item: nav.pricing },
                { kind: "link", item: nav.docs },
                { kind: "group", id: "company", title: company, items: nav.company },
              ]}
              extras={nav.product.explore}
              careersHref={nav.careers.href}
              openRoles={openRoles}
              status={status}
              signIn={signedIn ? null : nav.signIn}
              primary={primary}
              {...(languages ? { languages } : {})}
            />
          </div>
        </div>
      </div>
    </HeaderFrame>
  );
}
