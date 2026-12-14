import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { buildMetadata } from "@/lib/seo/metadata";
import { definedTermSchema, techArticleSchema } from "@/lib/seo/json-ld";
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";
import { PLAN_FACT_LINE } from "@/lib/content/plan-facts";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { getTerm, getTermSlugs } from "@/lib/content/glossary";

type Params = { params: Promise<{ slug: string }> };

/** 40-60 word quotable summary: the definition, extended with body sentences until it is long enough. */
function summaryOf(definition: string, body: string[]): string {
  const words = (x: string) => x.split(/\s+/).filter(Boolean).length;
  let out = definition.trim();
  const sentences = (body[0] ?? "").match(/[^.!?]+[.!?]+/g) ?? [];
  for (const sentence of sentences) {
    if (words(out) >= 40) break;
    if (words(`${out} ${sentence.trim()}`) > 60) break;
    out = `${out} ${sentence.trim()}`;
  }
  return out;
}

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}

export function generateStaticParams() {
  return getTermSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const t = getTerm(params.slug);
  if (!t) return { title: "Not found", robots: { index: false } };

  return buildMetadata({
    path: `/learn/${t.slug}`,
    title: `What is ${t.term}${t.aka ? ` (${t.aka})` : ""}?`,
    description: t.definition,
    keywords: [t.term, ...(t.aka ? [t.aka] : []), "definition", "meaning"],
  });
}

export default async function TermPage(props: Params) {
  const params = await props.params;
  const t = getTerm(params.slug);
  if (!t) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/learn/${t.slug}`;
  const signupUrl = getAppSignupUrl();
  const related = t.related
    .map((slug) => getTerm(slug))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return (
    <SiteShell>
      <JsonLd
        data={techArticleSchema({
          url,
          headline: `What is ${t.term}?`,
          description: t.definition,
          datePublished: GEO_PASS_UPDATED,
          dateModified: GEO_PASS_UPDATED,
          siteUrl: base,
          about: t.term,
        })}
      />
      <JsonLd
        data={definedTermSchema({
          name: t.term,
          description: t.definition,
          url,
          siteUrl: base,
        })}
      />

      <article className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Learn", url: `${base}/learn` },
            { name: t.term, url },
          ]}
        />

        <header className="mb-8">
          <h1 className="text-4xl font-bold tracking-tight">
            {t.term}
            {t.aka ? (
              <span className="text-muted-foreground"> ({t.aka})</span>
            ) : null}
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Written by the basefyio team. Last updated:{" "}
            <time dateTime={GEO_PASS_UPDATED}>{formatDate(GEO_PASS_UPDATED)}</time>.
          </p>
          <div className="mt-6 rounded-xl border border-border bg-accent/30 p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">In short</p>
            <p className="mt-2 text-lg text-foreground">{summaryOf(t.definition, t.body)}</p>
          </div>
        </header>

        <div className="prose prose-neutral max-w-none dark:prose-invert">
          {t.body.map((para, i) => (
            <p key={i}>{para}</p>
          ))}
        </div>

        {related.length > 0 && (
          <section className="mt-12 border-t border-border pt-8">
            <h2 className="mb-4 text-xl font-semibold tracking-tight">
              Related terms
            </h2>
            <div className="flex flex-wrap gap-2">
              {related.map((r) => (
                <Link
                  key={r.slug}
                  href={`/learn/${r.slug}`}
                  className="rounded-full border border-border px-4 py-1.5 text-sm transition-colors hover:border-primary/50 hover:bg-accent"
                >
                  {r.term}
                </Link>
              ))}
            </div>
          </section>
        )}

        <section className="mt-12">
          <h2 className="mb-2 text-lg font-semibold">basefyio in numbers</h2>
          <p className="text-sm text-muted-foreground">
            {PLAN_FACT_LINE} See{" "}
            <Link href="/docs/pricing-and-limits" className="underline underline-offset-2 hover:text-foreground">
              pricing and limits
            </Link>
            .
          </p>
        </section>

        {t.seeAlso && t.seeAlso.length > 0 && (
          <section className="mt-12 rounded-xl border border-border bg-accent/30 p-6">
            <h2 className="mb-3 text-lg font-semibold">
              {t.term} in basefyio
            </h2>

            <ul className="space-y-2">
              {t.seeAlso.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="inline-flex items-center gap-1 text-sm font-medium text-primary transition-colors hover:underline"
                  >
                    {link.label}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mt-8 flex flex-col items-start gap-4 rounded-xl border border-border bg-accent/30 p-8 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold">See it in practice</h2>
            <p className="mt-1 text-muted-foreground">
              basefyio gives you database, auth, storage, and a REST API in
              minutes.
            </p>
          </div>
          <Link
            href={signupUrl}
            className="inline-flex h-10 shrink-0 items-center gap-1 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Get started
            <ArrowRight className="h-4 w-4" />
          </Link>
        </section>
      </article>
    </SiteShell>
  );
}
