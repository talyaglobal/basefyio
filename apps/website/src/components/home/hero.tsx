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
import { Link } from "@/ui/link";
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
 * Block 1: what basefyio is, in one heading and one sentence, the document line, the one action,
 * and on the right the install command and the same query as a basefyio-js call and as curl.
 * There is no response beside them: no recording of this request exists yet, and a response is
 * never typed by hand (plan 3.4).
 */
export function Hero({ release, changelogUrl, freePlan, signupUrl }: HeroProps) {
  const buildVersion = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  const versionValue = (release?.version ?? buildVersion ?? "").replace(/^v/, "");
  const versionHref = release ? `${changelogUrl}/${release.slug}` : changelogUrl;

  return (
    <Section rule={false} className="pt-12 md:pt-20">
      <Container className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-10">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-7">
          <Heading level={1} size="site-h1">
            Every project gets its own SQL database
          </Heading>
          <Lead>
            With a REST API, sign-in, file storage, realtime, document stores and vector search on top. Use the hosted
            service in Germany, or run the same code on your own servers.
          </Lead>
          <DocLine
            version={versionValue ? { value: versionValue, href: versionHref } : undefined}
            updated={release?.date}
            dateLabel="Released"
            licence={{ label: "AGPL-3.0 server, MIT clients", href: `${GITHUB_URL}/blob/main/COPYRIGHT.md` }}
            region={REGION_LINE}
          />
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-2">
            <Button href={signupUrl} variant="primary" size="lg">
              Start a project
            </Button>
            <Link href={docsUrl()} className="text-prose">
              Read the docs
            </Link>
          </div>
          <p className="text-body-sm text-muted-foreground">
            {freePlan
              ? `Free plan: ${formatPlanPrice(freePlan.priceMonthly)}, ${formatPlanCount(freePlan.maxProjects)} projects, ${formatPlanBytes(freePlan.maxDbSizeBytes)} database. No card needed.`
              : "The Free plan needs no card."}
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
          <CodeBlock code="npm install basefyio-js" lang="bash" title="Install" />
          <Tabs
            label="The same query"
            items={[
              {
                id: "js",
                label: "JavaScript",
                content: (
                  <div className="flex flex-col gap-2">
                    <CodeBlock code={JS_EXAMPLE} lang="javascript" title="basefyio-js" />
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
                    <CodeBlock code={curlExample(getPublicApiUrl())} lang="bash" title="REST API" />
                    <SourceLine source={{ label: "REST API reference", href: docsUrl("/docs/api") }} />
                  </div>
                ),
              },
            ]}
          />
        </div>
      </Container>
    </Section>
  );
}
