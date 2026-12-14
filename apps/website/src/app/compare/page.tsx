import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, GitCompare } from "lucide-react";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { COMPARISONS } from "@/lib/content/comparisons";
import { PLAN } from "@/lib/content/plan-facts";

const TITLE = "Compare basefyio";
const DESCRIPTION =
  "Honest comparisons of basefyio with other backend platforms — Supabase, Firebase, and more. See how the database backend stacks up on isolation, queries, and lock-in.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/compare",
    title: TITLE,
    description: DESCRIPTION,
    keywords: COMPARISONS.map((c) => `basefyio vs ${c.competitor}`),
  });
}

export default async function CompareIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Comparisons",
          COMPARISONS.map((c) => ({
            name: c.title,
            url: `${base}/compare/${c.slug}`,
            description: c.description,
          })),
        )}
      />
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6">
        <header className="mb-12">
          <h1 className="text-4xl font-bold tracking-tight">{TITLE}</h1>
          <p className="mt-3 text-lg text-muted-foreground">{DESCRIPTION}</p>
        </header>

        <HubIntro
          base={base}
          path="/compare"
          name="Compare basefyio"
          description={DESCRIPTION}
          paragraphs={["These pages compare basefyio with other backend platforms, one platform per page. Each page has a feature table, a short verdict, and a list of when the other platform is the better pick.", "Competitor details come from their public pages, with sources listed at the bottom of each comparison. Where basefyio is the weaker choice, the page says so.", `The Free plan of basefyio includes ${PLAN.free.projects} and a ${PLAN.free.database} per team; Pro costs ${PLAN.pro.perMonth}.`]}
          items={COMPARISONS.map((c) => ({ name: c.title, url: `${base}/compare/${c.slug}` }))}
        />

        <div className="grid gap-6 sm:grid-cols-2">
          {COMPARISONS.map((c) => (
            <Link
              key={c.slug}
              href={`/compare/${c.slug}`}
              className="group rounded-xl border border-border p-6 transition-colors hover:border-primary/50 hover:bg-accent/40"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
                <GitCompare className="h-5 w-5" aria-hidden />
              </div>
              <h2 className="mt-4 text-xl font-semibold tracking-tight">
                basefyio vs. {c.competitor}
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">
                {c.intro}
              </p>
              <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary">
                See the comparison
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </Link>
          ))}
        </div>
      </div>
    </SiteShell>
  );
}
