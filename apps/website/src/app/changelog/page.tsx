import type { Metadata } from "next";
import { padVersion } from "@/lib/version-format";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { PageHeader } from "@/components/page/parts";
import { KIND_LABEL, KIND_TONE } from "@/components/changelog/kind";
import { getChangelog } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Badge } from "@/ui/badge";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";

const TITLE = "Changelog";
const DESCRIPTION = "Every basefyio release with its notes: what is new, what is fixed and what to know before you update.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/changelog", title: TITLE, description: DESCRIPTION });
}

function formatDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export default async function ChangelogPage() {
  const [reading, siteUrl] = await Promise.all([getChangelog(), getSiteUrlFromRequest()]);
  const base = siteUrl.replace(/\/$/, "");
  const entries = reading?.entries ?? [];

  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Changelog", url: `${base}/changelog` },
          ]}
        />
        <PageHeader title="Changelog" lead="Every release, newest first. Each one says what changed and whether you need to do anything." />
        {entries.length === 0 ? (
          <p className="text-prose text-muted-foreground">The release list could not be read just now. Try again in a minute.</p>
        ) : (
          <ol className="flex max-w-[48rem] flex-col">
            {entries.map((e) => (
              <li key={e.slug} className="grid gap-x-8 gap-y-2 border-t border-border py-6 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
                <div className="flex flex-col gap-2 text-body-sm text-muted-foreground">
                  <time dateTime={e.date}>{formatDate(e.date)}</time>
                  <div className="flex flex-wrap items-center gap-2">
                    {e.version ? <Badge tone="brand">v{padVersion(e.version)}</Badge> : null}
                    {e.kind ? <Badge tone={KIND_TONE[e.kind]}>{KIND_LABEL[e.kind]}</Badge> : null}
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
