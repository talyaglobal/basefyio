import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { padVersion } from "@/lib/version-format";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { PageHeader } from "@/components/page/parts";
import { KIND_TONE, kindLabels } from "@/components/changelog/kind";
import { getChangelog } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Badge } from "@/ui/badge";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.changelog.meta");
  return buildMetadata({ path: "/changelog", title: t("title"), description: t("description") });
}

function formatDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export default async function ChangelogPage() {
  const [reading, siteUrl] = await Promise.all([getChangelog(), getSiteUrlFromRequest()]);
  const base = siteUrl.replace(/\/$/, "");
  const entries = reading?.entries ?? [];
  const [t, crumbs, pages] = await Promise.all([
    getTranslations("content.changelog"),
    getTranslations("content.breadcrumbs"),
    getTranslations("shell.nav.items"),
  ]);
  const kinds = kindLabels(await getTranslations("content.changelog.kind"));

  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), url: `${base}/` },
            { name: pages("changelog.label"), url: `${base}/changelog` },
          ]}
        />
        <PageHeader title={t("meta.title")} lead={t("lead")} />
        {entries.length === 0 ? (
          <p className="text-prose text-muted-foreground">{t("unavailable")}</p>
        ) : (
          <ol className="flex max-w-[48rem] flex-col">
            {entries.map((e) => (
              <li key={e.slug} className="grid gap-x-8 gap-y-2 border-t border-border py-6 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
                <div className="flex flex-col gap-2 text-body-sm text-muted-foreground">
                  <time dateTime={e.date}>{formatDate(e.date)}</time>
                  <div className="flex flex-wrap items-center gap-2">
                    {e.version ? <Badge tone="brand">v{padVersion(e.version)}</Badge> : null}
                    {e.kind ? <Badge tone={KIND_TONE[e.kind]}>{kinds[e.kind]}</Badge> : null}
                  </div>
                </div>
                <div className="min-w-0">
                  <h2 className="text-doc-h3 font-semibold text-foreground">
                    <Link href={`/changelog/${e.slug}`} variant="quiet" className="text-foreground">{e.title}</Link>
                  </h2>
                  {e.summary ? <p className="mt-2 text-prose text-muted-foreground">{e.summary}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Container>
    </SiteShell>
  );
}
