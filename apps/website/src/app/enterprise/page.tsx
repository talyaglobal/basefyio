import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { ClientMessages } from "@/components/i18n/client-messages";
import { Block, Measure, PageHeader } from "@/components/page/parts";
import { ENTERPRISE_EXTRAS, ENTERPRISE_STARTING_LIMITS } from "@/components/pricing/plan-cards";
import { InquiryForm } from "@/components/enterprise/inquiry-form";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { getLaunchView } from "@/lib/launch-pricing";
import { usd } from "@/lib/launch-pricing-core";
import { buildMetadata } from "@/lib/seo/metadata";
import { getPublicApiUrl, getSiteUrlFromRequest, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";

const TITLE = "Enterprise";
const DESCRIPTION =
  "basefyio Enterprise: higher limits and priority support at a starting price you can choose right away. Need more? Request an assessment and we quote it.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/enterprise", title: TITLE, description: DESCRIPTION });
}

/** The enterprise plan: the limits it starts with, how the price is set, then the assessment form for more. */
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
          lead={`For organizations that need limits beyond the Pro plan. Starting at ${from} per month.`}
        />

        <Block title="What Enterprise includes" first>
          <Measure>
            <ul className="flex flex-col border-t border-border text-prose text-foreground">
              {[...ENTERPRISE_STARTING_LIMITS.map(([label, value]) => `${label}: ${value}`), ...ENTERPRISE_EXTRAS].map((line) => (
                <li key={line} className="border-b border-border py-3">
                  {line}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-prose text-muted-foreground">
              These are the starting limits, for the whole organization. Every project runs on the platform&apos;s
              shared database server, as on the other plans.
            </p>
            <Button href={signupUrl("enterprise")} variant="primary" size="lg" className="mt-6">
              Choose Enterprise
            </Button>
          </Measure>
        </Block>

        <Block title="How the price is set">
          <Measure>
            <div className="flex flex-col gap-4 text-prose text-foreground">
              <p>
                Enterprise starts at {from} per month
                {launch.active
                  ? `. That is a launch special price; when the launch ends, the regular starting price of ${usd(launch.enterpriseRegularFromUsd)} per month applies.`
                  : "."}
              </p>
              <p>
                If your usage goes beyond the starting limits, the plan can be priced higher. You tell us what you run
                and what you expect; we assess it and quote the difference. Nothing is added to the bill
                automatically.
              </p>
              <p>
                Prices are in US dollars and exclude applicable taxes. To compare with the other plans, see{" "}
                <Link href="/pricing">pricing</Link>.
              </p>
            </div>
          </Measure>
        </Block>

        <Block title="Request an assessment" id="assessment">
          <Measure>
            <ClientMessages paths={["ui.field", "ui.errorSummary", "ui.countedTextarea"]}>
              <InquiryForm apiUrl={getPublicApiUrl()} contactEmail={CONTACT_EMAIL} />
            </ClientMessages>
          </Measure>
        </Block>
      </Container>
    </SiteShell>
  );
}
