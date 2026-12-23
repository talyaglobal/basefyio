import { getLocale } from "@basefyio/i18n";
import { getTranslations } from "next-intl/server";
import { CookieSettingsButton } from "@/components/cookie-settings-button";
import { externalLinkProps } from "@/lib/external-link";
import { getSiteLocale } from "@/lib/i18n/server";
import { padVersion } from "@/lib/version-format";
import { CompanyBlock } from "@/components/page/company-block";
import { MarketingFeedback } from "@/components/marketing-feedback";
import { RegionalPrivacyLink } from "@/components/regional-privacy-link";
import { getAppPortalUrl } from "@/lib/site-url";
import { GithubMark } from "@/ui/glyph";
import { Logo } from "@/ui/logo";
import { StatusPill } from "@/ui/status-pill";
import { LanguageSwitcher, type LanguageOption } from "./language-switcher";
import { HiringBadge } from "./menu-parts";
import { GITHUB_URL, siteNav, translateNav } from "./nav";
import { NavLink } from "./nav-link";
import { getShellStatus } from "./shell-data";
import { ThemeSelect } from "./theme-select";

const itemClass =
  "inline-flex min-h-6 items-center text-start text-body text-muted-foreground transition-colors duration-fast ease-site hover:text-foreground";
const metaLink = "rounded-[4px] transition-colors duration-fast ease-site hover:text-foreground";

export interface SiteFooterProps {
  onApex?: boolean;
  /** Published job postings. Above zero, Careers carries a gold "Hiring" label. */
  openRoles?: number;
}

/**
 * The one footer, on the subtle ground under a hairline. The brand block (wordmark, the one-line
 * definition, the source on GitHub), five columns of plain links (Product, Developers, Resources,
 * Company, Legal), then the document line: the live status pill (a neutral "Status" link when the
 * status summary does not answer), the build's version linked to the changelog, the licences, the
 * region, llms.txt and RSS, and the theme control.
 */
export async function SiteFooter({ onApex = true, openRoles = 0 }: SiteFooterProps) {
  const [t, navT, themeT, status, { locale, enabled }] = await Promise.all([
    getTranslations("shell"),
    getTranslations("shell.nav"),
    getTranslations("shell.theme"),
    getShellStatus(),
    getSiteLocale(),
  ]);
  const nav = translateNav(siteNav(onApex), navT);
  const theme = <ThemeSelect text={{ label: themeT("label"), system: themeT("system"), light: themeT("light"), dark: themeT("dark") }} />;
  const version = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  // Route handlers, not pages: plain anchors (next/link would try to prefetch them as pages).
  const apexRoot = nav.home.replace(/\/$/, "");

  return (
    <footer className="border-t border-border bg-subtle">
      <div className="mx-auto w-full max-w-6xl px-6 pb-8 pt-14 md:pt-16">
        <div className="grid grid-cols-2 gap-x-8 gap-y-10 sm:grid-cols-3 md:grid-cols-[repeat(5,minmax(min-content,1fr))] lg:grid-cols-[minmax(0,2fr)_repeat(5,minmax(min-content,1fr))]">
          <div className="col-span-2 flex flex-col items-start gap-4 sm:col-span-3 md:col-span-5 lg:col-span-1 lg:pr-6">
            <NavLink href={nav.home} className="inline-flex rounded-[6px] text-foreground" aria-label={t("homeLink")}>
              <Logo height={22} title="" className="text-logo" />
            </NavLink>
            <p className="max-w-[18rem] text-body text-muted-foreground">
              {t("footer.tagline")}
            </p>
            <a
              href={GITHUB_URL}
              {...externalLinkProps(GITHUB_URL)}
              className="inline-flex items-center gap-2 rounded-[6px] text-body font-medium text-foreground transition-colors duration-fast ease-site hover:text-brand-text"
            >
              <GithubMark size={18} />
              {t("footer.source")}
            </a>
          </div>

          {nav.footer.map((col) => (
            <nav key={col.group} aria-label={navT(`groups.${col.group}`)}>
              <p className="text-body-sm font-medium text-foreground">{navT(`groups.${col.group}`)}</p>
              <ul className="mt-4 flex flex-col gap-2.5">
                {col.items.map((entry) => (
                  <li key={entry.href}>
                    <NavLink href={entry.href} className={itemClass}>
                      {entry.label}
                    </NavLink>
                    {entry.href === nav.careers.href && openRoles > 0 ? (
                      <span className="ml-2 align-middle">
                        <HiringBadge>{t("hiring")}</HiringBadge>
                      </span>
                    ) : null}
                  </li>
                ))}
                {col.group === "company" ? (
                  <li>
                    <MarketingFeedback appUrl={getAppPortalUrl()} className={itemClass} />
                  </li>
                ) : null}
                {col.group === "legal" ? (
                  <>
                    <li>
                      <RegionalPrivacyLink className={itemClass} leavesHost={!onApex} />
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

        <CompanyBlock className="mt-10" />

        <div className="mt-14 flex flex-col gap-5 border-t border-border pt-6 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
            <StatusPill
              state={status?.state ?? "unknown"}
              label={status?.label ?? t("footer.status")}
              href={nav.status}
              className="self-start sm:self-auto"
            />
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-muted-foreground">
              {version ? (
                <>
                  <NavLink href={nav.changelog} className={metaLink}>
                    v{padVersion(version)}
                  </NavLink>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <NavLink href={`${GITHUB_URL}/blob/main/COPYRIGHT.md`} className={metaLink}>
                {t("footer.licences")}
              </NavLink>
              <span aria-hidden="true">·</span>
              <a href={`${apexRoot}/llms.txt`} className={metaLink}>
                llms.txt
              </a>
              <span aria-hidden="true">·</span>
              <a href={`${apexRoot}/feed.xml`} className={metaLink}>
                {/* i18n-lint-disable-next-line -- the name of a file format, like llms.txt beside it */}
                RSS
              </a>
            </p>
          </div>
          {enabled.length > 1 ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <LanguageMenu locale={locale} enabled={enabled} />
              {theme}
            </div>
          ) : (
            theme
          )}
        </div>
      </div>
    </footer>
  );
}

function option(code: string): LanguageOption {
  return { code, nativeName: getLocale(code)?.nativeName ?? code };
}

async function LanguageMenu({ locale, enabled }: { locale: string; enabled: string[] }) {
  const t = await getTranslations("language");
  return <LanguageSwitcher current={option(locale)} options={enabled.map(option)} label={t("label")} menuLabel={t("menu")} />;
}
