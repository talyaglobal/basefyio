import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Block, Measure, PageHeader } from "@/components/page/parts";
import { ENTERPRISE_INCLUDES } from "@/components/pricing/plan-cards";
import { InquiryForm } from "@/components/enterprise/inquiry-form";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { getLaunchView } from "@/lib/launch-pricing";
import { usd } from "@/lib/launch-pricing-core";
import { buildMetadata } from "@/lib/seo/metadata";
import { getPublicApiUrl, getSiteUrlFromRequest } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";

const TITLE = "Enterprise";
const DESCRIPTION =
  "basefyio Enterprise: limits set for your workload in a contract and priority support, quoted after we assess what you run. Request an assessment.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/enterprise", title: TITLE, description: DESCRIPTION });
}

/** The enterprise plan and the way to a quote: what it includes, how the price is set, then the form. */
export default async function EnterprisePage() {
  const [siteUrl, launch] = await Promise.all([getSiteUrlFromRequest(), getLaunchView()]);
  const base = siteUrl.replace(/\/$/, "");
  const url = `${base}/enterprise`;
  const from = usd(launch.enterpriseFromUsd);

  return (
    <SiteShell closing={false}>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebPage",
          "@id": `${url}#webpage`,
          url,
          name: "basefyio Enterprise",
          description: DESCRIPTION,
          isPartOf: { "@id": `${base}/#website` },
        }}
      />
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Pricing", url: `${base}/pricing` },
            { name: "Enterprise", url },
          ]}
        />
        <PageHeader
          title="Enterprise"
          lead={`For organizations that need limits beyond the Pro plan. From ${from} per month, quoted for what you run.`}
        />

        <Block title="What Enterprise includes" first>
          <Measure>
            <ul className="flex flex-col border-t border-border text-prose text-foreground">
              {ENTERPRISE_INCLUDES.map((line) => (
                <li key={line} className="border-b border-border py-3">
                  {line}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-prose text-muted-foreground">
              Every project runs on the platform&apos;s shared database server, as on the other plans. Enterprise is
              set up for your organization by our team; it is not bought in the dashboard.
            </p>
          </Measure>
        </Block>

        <Block title="How the price is set">
          <Measure>
            <div className="flex flex-col gap-4 text-prose text-foreground">
              <p>
                Enterprise starts at {from} per month
                {launch.active
                  ? `. That is the launch price, until ${launch.endsOn}; when launch pricing ends, the regular starting price of ${usd(launch.enterpriseRegularFromUsd)} per month applies.`
                  : "."}
              </p>
              <p>
                The price grows with the limits you need above the starting point: projects, database size, file
                storage, API requests, egress and monthly active users. You tell us what you run and what you expect;
                we assess it and answer with a quote. No price is fixed before that.
              </p>
              <p>
                Prices are in US dollars and exclude applicable taxes. To compare with the self-serve plans, see{" "}
                <Link href="/pricing">pricing</Link>.
              </p>
            </div>
          </Measure>
        </Block>

        <Block title="Request an assessment" id="assessment">
          <Measure>
            <InquiryForm apiUrl={getPublicApiUrl()} contactEmail={CONTACT_EMAIL} />
          </Measure>
        </Block>
      </Container>
    </SiteShell>
  );
}
