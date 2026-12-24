import { ArrowRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatDay } from "@/lib/i18n/dates";
import { padVersion } from "@/lib/version-format";
import { LocaleLink } from "@/ui/locale-link";
import { releaseLanguage, type ChangelogReading } from "@/lib/platform-data";
import { Container } from "@/ui/container";
import { cx } from "@/ui/cx";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SourceLine } from "@/ui/source-line";

/**
 * Block 7: the last five releases from the changelog as a timeline (date, version, title), newest
 * first, each linking to its entry. One sentence when the changelog does not answer.
 */
export function Shipped({ changelog, changelogUrl }: { changelog: ChangelogReading | null; changelogUrl: string }) {
  const t = useTranslations("home.shipped");
  const locale = useLocale();
  const releases = changelog?.entries.filter((e) => e.version).slice(0, 5) ?? [];
  return (
    <Section spacing="spacious" aria-labelledby="shipped-title" data-home-section="shipped">
      <Container className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-10">
        <div className="flex flex-col gap-4 lg:col-span-4">
          <h2 id="shipped-title" className="text-balance text-site-h2 font-semibold text-foreground md:text-site-h2-lg">
            {t("title")}
          </h2>
          <p className="text-prose text-muted-foreground">{t("lead")}</p>
          <Link href={changelogUrl} className="inline-flex items-center gap-1 self-start text-body">
            {t("read")}
            <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
          </Link>
        </div>
        <div className="lg:col-span-8">
          {releases.length > 0 ? (
            <>
              <ol className="relative flex flex-col">
                {releases.map((r, i) => (
                  <li key={r.slug} className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-4">
                    <span aria-hidden="true" className="relative flex justify-center">
                      <span className={cx("absolute w-px bg-border-strong", i === 0 ? "top-6" : "top-0", i === releases.length - 1 ? "h-6" : "bottom-0")} />
                      <svg viewBox="0 0 12 12" width="12" height="12" className="relative mt-[1.125rem]">
                        <circle
                          cx="6"
                          cy="6"
                          r="5"
                          strokeWidth="2"
                          className={i === 0 ? "fill-brand stroke-brand-subtle-strong" : "fill-background stroke-brand-text"}
                        />
                      </svg>
                    </span>
                    <LocaleLink
                      href={`${changelogUrl}/${r.slug}`}
                      className="group -mx-3 flex flex-col gap-1 rounded-[10px] px-3 py-3.5 transition-colors duration-fast ease-site hover:bg-subtle sm:flex-row sm:items-baseline sm:gap-5"
                    >
                      <span className="flex shrink-0 items-baseline gap-3 text-body-sm sm:w-48">
                        <time dateTime={r.date} className="tabular-nums text-muted-foreground">
                          {formatDay(r.date, locale)}
                        </time>
                        <span className="tabular-nums font-medium text-brand-text">v{padVersion(r.version)}</span>
                      </span>
                      <span className="min-w-0 text-prose text-foreground group-hover:underline group-hover:decoration-1 group-hover:underline-offset-[3px]" {...releaseLanguage(r, locale)}>
                        {r.title}
                      </span>
                    </LocaleLink>
                  </li>
                ))}
              </ol>
              <SourceLine className="mt-4" source={{ label: t("source"), href: changelogUrl }} date={changelog?.readAt} dateLabel="Read" />
            </>
          ) : (
            <p className="text-prose text-foreground">
              {t.rich("unavailable", { link: (words) => <Link href={changelogUrl}>{words}</Link> })}
            </p>
          )}
        </div>
      </Container>
    </Section>
  );
}
