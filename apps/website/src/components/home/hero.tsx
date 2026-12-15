import { GITHUB_URL, REGION_LINE } from "@/components/site/nav";
import { docsUrl } from "@/lib/public-hosts";
import { formatPlanBytes, formatPlanCount, formatPlanPrice, type ChangelogEntry, type PublicPlan } from "@/lib/platform-data";
import { getPublicApiUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { CodeBlock } from "@/ui/code-block";
import { Container } from "@/ui/container";
import { DocLine } from "@/ui/doc-line";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { shotSourceLine } from "@/lib/shots";
import { ProductShot } from "./product-shot";
import { Section } from "@/ui/section";
import { SourceLine } from "@/ui/source-line";
import { Tabs } from "@/ui/tabs";

/** The minimal use of basefyio-js, as its README gives it (packages/sdk/README.md), wrapped to fit the column. */
const JS_EXAMPLE = `import { createClient } from 'basefyio-js';

const basefyio = createClient({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_ANON_KEY',
});

const { data, error } = await basefyio
  .from('todos')
  .select('*')
  .eq('done', false);`;

function curlExample(apiUrl: string): string {
  return `curl -G "${apiUrl}/api/rest/v1/todos" \\
  -d "select=*" -d "done=eq.false" \\
  -H "apikey: YOUR_ANON_KEY"`;
}

export interface HeroProps {
  /** The newest changelog entry with a version, or null when the changelog did not answer. */
  release: ChangelogEntry | null;
  changelogUrl: string;
  /** The live Free plan, or null when the plans endpoint did not answer. */
  freePlan: PublicPlan | null;
  signupUrl: string;
}

/**
 * Block 1: the two-column opening. Left, the headline at display size with its key phrase in the
 * brand colour; right, the one sentence, the one action and the document line. Under both, a
 * tinted panel with the install command and the same query as a basefyio-js call and as curl,
 * beside a screenshot of the dashboard. No response is shown: no recording of this request
 * exists yet, and a response is never typed by hand (plan 3.4).
 */
export function Hero({ release, changelogUrl, freePlan, signupUrl }: HeroProps) {
  const buildVersion = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  const versionValue = (release?.version ?? buildVersion ?? "").replace(/^v/, "");
  const versionHref = release ? `${changelogUrl}/${release.slug}` : changelogUrl;

  return (
    <Section rule={false} className="pb-16 pt-12 md:pb-24 md:pt-20">
      <Container className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-end lg:gap-10">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-7">
          <Heading level={1} size="site-h1" className="lg:text-display">
            Every project gets <span className="block text-brand-text">its own SQL database</span>
          </Heading>
        </div>
        <div className="flex min-w-0 flex-col gap-5 lg:col-span-5 lg:pb-2">
          <Lead>
            With a REST API, sign-in, file storage, realtime, document stores and vector search on top. Use the hosted
            service in Germany, or run the same code on your own servers.
          </Lead>
          <div className="flex flex-wrap items-center gap-3">
            <Button href={signupUrl} variant="primary" size="lg">
              Start a project
            </Button>
            <Button href={docsUrl()} variant="secondary" size="lg">
              Read the docs
            </Button>
          </div>
          <p className="text-body-sm text-muted-foreground">
            {freePlan
              ? `Free plan: ${formatPlanPrice(freePlan.priceMonthly)}, ${formatPlanCount(freePlan.maxProjects)} projects, ${formatPlanBytes(freePlan.maxDbSizeBytes)} database. No card needed.`
              : "The Free plan needs no card."}
          </p>
        </div>
      </Container>

      <Container className="mt-12 md:mt-16">
        <div className="grid grid-cols-1 gap-6 rounded-[8px] border border-brand-border bg-brand-subtle p-4 sm:p-6 lg:grid-cols-12 lg:gap-8 lg:p-8">
          <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
            <CodeBlock code="npm install basefyio-js" lang="bash" title="Install" ground="paper" />
            <Tabs
              label="The same query"
              items={[
                {
                  id: "js",
                  label: "JavaScript",
                  content: (
                    <div className="flex flex-col gap-2">
                      <CodeBlock code={JS_EXAMPLE} lang="javascript" title="basefyio-js" ground="paper" />
                      <SourceLine
                        source={{ label: "basefyio-js README", href: `${GITHUB_URL}/blob/main/packages/sdk/README.md` }}
                      />
                    </div>
                  ),
                },
                {
                  id: "curl",
                  label: "curl",
                  content: (
                    <div className="flex flex-col gap-2">
                      <CodeBlock code={curlExample(getPublicApiUrl())} lang="bash" title="REST API" ground="paper" />
                      <SourceLine source={{ label: "REST API reference", href: docsUrl("/docs/api") }} />
                    </div>
                  ),
                },
              ]}
            />
          </div>
          <figure className="flex min-w-0 flex-col gap-2 lg:col-span-7 lg:self-center">
            <ProductShot
              name="overview"
              alt="The overview page of a test project in the basefyio dashboard: status, last import, integrations, data snapshot and resources."
            />
            <figcaption className="text-body-sm text-muted-foreground">{shotSourceLine("overview")}</figcaption>
          </figure>
        </div>
        <DocLine
          className="mt-4"
          version={versionValue ? { value: versionValue, href: versionHref } : undefined}
          updated={release?.date}
          dateLabel="Released"
          licence={{ label: "AGPL-3.0 server, MIT clients", href: `${GITHUB_URL}/blob/main/COPYRIGHT.md` }}
          region={REGION_LINE}
        />
      </Container>
    </Section>
  );
}
