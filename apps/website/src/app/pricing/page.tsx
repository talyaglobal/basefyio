import type { Metadata } from "next";
import { EDUCATION_LINE } from "@/components/home/pricing";
import { PlanTable } from "@/components/pricing/plan-table";
import { JsonLd } from "@/components/seo/json-ld";
import { SiteShell } from "@/components/site-shell";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { docsUrl } from "@/lib/public-hosts";
import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  formatUsdRate,
  getPublicPlans,
  getPublicRates,
  type PlansReading,
} from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getPublicApiUrl, getSiteUrlFromRequest } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { InlineCode } from "@/ui/inline-code";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

const TITLE = "Pricing";
const DESCRIPTION =
  "basefyio plans and limits, read live from the plans endpoint: what each limit counts, what happens when you reach one, idle projects, usage rates and billing.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/pricing", title: TITLE, description: DESCRIPTION });
}

/** What each limit counts, as the platform measures it (fact sheet: plans.limits-scope, limits.*). */
const WHAT_COUNTS: Array<{ limit: string; counts: string }> = [
  {
    limit: "Projects",
    counts:
      "Active and sleeping projects of the organization. Projects in the trash, deactivated projects and preview branches do not count.",
  },
  {
    limit: "Database size",
    counts: "The databases of all projects of the organization added together, measured every hour.",
  },
  {
    limit: "File storage",
    counts:
      "The files in all buckets of the organization added together. A finished upload counts at once; the total is measured again every 6 hours.",
  },
  {
    limit: "API requests",
    counts: "Requests to the projects of the organization, per calendar month.",
  },
  {
    limit: "Egress",
    counts: "The bytes of the responses the API sends, per calendar month. Uploads do not count.",
  },
  {
    limit: "Monthly active users",
    counts:
      "Distinct end users of the organization's projects who signed in, refreshed a session or called the API with their token in a calendar month. Counted with an estimate (about 0.8% error) that is recalculated every hour.",
  },
  {
    limit: "Team members",
    counts: "Members of the organization.",
  },
];

function pricingFaqs(reading: PlansReading | null): Array<{ question: string; answer: string }> {
  const faqs: Array<{ question: string; answer: string }> = [];
  if (reading) {
    const parts = reading.plans.map(
      (p) =>
        `${p.displayName} ${formatPlanPrice(p.priceMonthly)} per month (${formatPlanCount(p.maxProjects)} projects, ${formatPlanBytes(p.maxDbSizeBytes)} database, ${formatPlanBytes(p.maxStorageBytes)} file storage)`,
    );
    faqs.push({
      question: "How much does basefyio cost?",
      answer: `basefyio has ${reading.plans.length} plans: ${parts.join("; ")}. Prices are in US dollars, charged monthly, and limits apply to the whole organization.`,
    });
  }
  faqs.push(
    {
      question: "Do the limits apply per project?",
      answer:
        "No. Every limit applies to the whole organization: the database size and the file storage are the totals over all of its projects.",
    },
    {
      question: "Is usage above the plan added to the bill?",
      answer:
        "No. A plan is charged at its flat monthly price. Database size, file storage, egress and API requests are never added to the charge.",
    },
    {
      question: "Is there a free trial?",
      answer:
        "No. The Free plan is the plan without a cost, and it needs no card. A paid plan is charged from the day you choose it.",
    },
    {
      question: "Is there a discount for education?",
      answer:
        "Yes. An organization gets 90% off a paid plan's monthly price once its owner verifies an academic e-mail address with a code sent to it.",
    },
  );
  return faqs;
}

function productSchema(base: string, reading: PlansReading) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${base}/pricing#product`,
    name: "basefyio",
    description: "Backend platform: its own SQL database per project, auth, storage, realtime and a REST API.",
    brand: { "@type": "Brand", name: "basefyio" },
    url: `${base}/pricing`,
    offers: reading.plans.map((p) => ({
      "@type": "Offer",
      name: p.displayName,
      price: (p.priceMonthly / 100).toFixed(2),
      priceCurrency: "USD",
      url: `${base}/pricing`,
      availability: "https://schema.org/InStock",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: (p.priceMonthly / 100).toFixed(2),
        priceCurrency: "USD",
        unitText: "MONTH",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
      },
    })),
  };
}

function faqPageSchema(faqs: Array<{ question: string; answer: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}

export default async function PricingPage() {
  const [plans, rates, siteUrl] = await Promise.all([getPublicPlans(), getPublicRates(), getSiteUrlFromRequest()]);
  const base = siteUrl.replace(/\/$/, "");
  const faqs = pricingFaqs(plans);
  const free = plans?.plans.find((p) => p.name === "free");
  const freeProjects = free && free.maxProjects ? free.maxProjects : null;

  return (
    <SiteShell>
      {plans ? <JsonLd data={productSchema(base, plans)} /> : null}
      <JsonLd data={faqPageSchema(faqs)} />

      <Section rule={false} className="pt-12 md:pt-16">
        <Container className="flex flex-col gap-4">
          <Heading level={1} size="site-h1">
            Pricing
          </Heading>
          <Lead>
            Each plan has a flat monthly price in US dollars and a set of limits for the whole organization. Usage beyond
            a limit is never added to the bill.
          </Lead>
        </Container>
      </Section>

      <Section id="plans" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            Plans
          </Heading>
          {plans ? (
            <div className="max-w-3xl">
              <PlanTable reading={plans} />
            </div>
          ) : (
            <p className="text-prose text-foreground">
              Plans are not available right now. Try again in a minute, or read the limits in the{" "}
              <Link href={docsUrl("/docs/pricing-and-limits")}>docs</Link>.
            </p>
          )}
          <ul className="flex max-w-3xl flex-col gap-2 text-prose text-foreground">
            <li>
              Enterprise: limits arranged with us for a contract. Write to{" "}
              <Link href={`mailto:${CONTACT_EMAIL}?subject=basefyio%20Enterprise`}>{CONTACT_EMAIL}</Link>.
            </li>
            <li>{EDUCATION_LINE}</li>
          </ul>
        </Container>
      </Section>

      <Section id="what-counts" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            What counts
          </Heading>
          <div className="max-w-3xl">
            <Table
              caption="How each limit is measured"
              density="prose"
              source={{ label: "Pricing and limits, in the docs", href: docsUrl("/docs/pricing-and-limits") }}
            >
              <THead>
                <Tr>
                  <Th>Limit</Th>
                  <Th>What counts</Th>
                </Tr>
              </THead>
              <TBody>
                {WHAT_COUNTS.map((row) => (
                  <Tr key={row.limit}>
                    <Th scope="row" className="whitespace-nowrap">
                      {row.limit}
                    </Th>
                    <Td>{row.counts}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </div>
          <p className="max-w-3xl text-prose text-foreground">
            Monthly counters (API requests, egress, monthly active users) start again at 00:00 UTC on the 1st of each
            month.
          </p>
        </Container>
      </Section>

      <Section id="limits" spacing="compact">
        <Container className="flex max-w-6xl flex-col gap-6">
          <Heading level={2} size="site-h2">
            When you reach a limit
          </Heading>
          <div className="flex max-w-3xl flex-col gap-4 text-prose text-foreground">
            <p>
              Projects, team members and file storage are checked when you add one. A new project, an invitation or an
              upload that would go past the limit is refused with HTTP <InlineCode>402</InlineCode> and a message that
              names the limit and the plan
              {freeProjects
                ? `, for example: “You have reached the maximum of ${freeProjects} projects on the Free plan. Please upgrade to create more projects.”`
                : "."}
            </p>
            <p>
              API requests, egress, monthly active users and database size are measured continuously. For each of the
              four the platform has an enforcement setting. While it is set to warn, nothing is refused and the usage
              beyond the limit shows in Billing. Where it is set to enforce, the organization&apos;s owners get an e-mail
              at 80% and at 100% of the limit, and only past 110% is anything refused: requests with HTTP{" "}
              <InlineCode>429</InlineCode> until the 1st of the next month (API requests, egress), new sign-ups with{" "}
              <InlineCode>402</InlineCode> while existing users can still sign in (monthly active users), and writes that
              add data with <InlineCode>402</InlineCode> while reads and deletes keep working (database size).
            </p>
            <p>
              Nothing is deleted when you pass a limit. To move to a smaller plan, the organization first has to fit its
              projects, members, file storage and database size.
            </p>
          </div>
        </Container>
      </Section>

      <Section id="idle-projects" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            Idle projects
          </Heading>
          <div className="flex max-w-3xl flex-col gap-4 text-prose text-foreground">
            <p>
              A project on the Free plan can be put to sleep after 14 days without an API request or dashboard activity.
              The project&apos;s creator and the organization&apos;s owners get an e-mail 3 days before. Projects on paid
              plans are never put to sleep.
            </p>
            <p>
              A sleeping project keeps its database, files, users and its place in the plan. The next request with its
              project key wakes it; sign-in and direct database connections can take a few seconds longer to come back.
              Sleeping projects are not included in the nightly backup.
            </p>
          </div>
        </Container>
      </Section>

      <Section id="usage-rates" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            Usage rates
          </Heading>
          {rates ? (
            <>
              <p className="max-w-3xl text-prose text-foreground">
                These rates feed the cost estimate per project in Billing. They are an estimate only and are not charged
                on top of the plan.
              </p>
              <div className="grid max-w-5xl grid-cols-1 gap-8 lg:grid-cols-2">
                <Table
                  caption="Storage, egress and requests"
                  source={{ label: "GET /api/billing/rates", href: `${getPublicApiUrl()}/api/billing/rates` }}
                  sourceDate={rates.readAt}
                >
                  <THead>
                    <Tr>
                      <Th>Item</Th>
                      <Th numeric>Rate</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    <Tr>
                      <Th scope="row">Database and file storage</Th>
                      <Td numeric>{formatUsdRate(rates.rates.diskUsdPerGbMonth)} per GB-month</Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">Egress</Th>
                      <Td numeric>{formatUsdRate(rates.rates.egressUsdPerGb)} per GB</Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">API requests</Th>
                      <Td numeric>
                        {rates.rates.apiRequestsUsdPerMillion === 0
                          ? "Included"
                          : `${formatUsdRate(rates.rates.apiRequestsUsdPerMillion)} per million`}
                      </Td>
                    </Tr>
                  </TBody>
                </Table>
                <Table
                  caption="Dedicated compute sizes: not available yet"
                  source={{ label: "GET /api/billing/rates", href: `${getPublicApiUrl()}/api/billing/rates` }}
                  sourceDate={rates.readAt}
                >
                  <THead>
                    <Tr>
                      <Th>Size</Th>
                      <Th numeric>vCPU</Th>
                      <Th numeric>Memory</Th>
                      <Th numeric>Per hour</Th>
                      <Th numeric>Per month</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {rates.rates.computeTiers.map((t) => (
                      <Tr key={t.name}>
                        <Th scope="row">{t.name}</Th>
                        <Td numeric>{t.vcpu}</Td>
                        <Td numeric>{t.memoryGb} GB</Td>
                        <Td numeric>{formatUsdRate(t.hourlyUsd)}</Td>
                        <Td numeric>{t.monthlyUsd !== undefined ? formatUsdRate(t.monthlyUsd) : "—"}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </div>
              <p className="max-w-3xl text-prose text-foreground">
                Today every project runs on the shared database server, and no CPU or memory is reserved for a single
                project. The dedicated sizes above cannot be chosen yet.
              </p>
            </>
          ) : (
            <p className="text-prose text-foreground">The usage rates are not available right now.</p>
          )}
        </Container>
      </Section>

      <Section id="billing" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            Billing
          </Heading>
          <ul className="flex max-w-3xl list-disc flex-col gap-2 pl-5 text-prose text-foreground">
            <li>Plans are charged at their flat monthly price, in US dollars, in advance.</li>
            <li>
              Moving to a higher plan is charged at once, with credit for the unused part of the current period.
            </li>
            <li>
              A move to a cheaper plan or to Free takes effect when the paid period ends. Moving to Free also needs any
              open balance paid first.
            </li>
            <li>A paid plan keeps a card on file. The Free plan needs no card.</li>
            <li>There is no free trial: the Free plan is the plan without a cost.</li>
            <li>
              If a renewal payment fails and is still unpaid after 3 days, the organization&apos;s account is frozen
              until the payment goes through.
            </li>
          </ul>
        </Container>
      </Section>

      <Section id="questions" spacing="compact">
        <Container className="flex flex-col gap-6">
          <Heading level={2} size="site-h2">
            Questions
          </Heading>
          <div className="flex max-w-3xl flex-col border-t-[1.5px] border-foreground">
            {faqs.map((faq) => (
              <div key={faq.question} className="border-b border-border py-5">
                <h3 className="text-doc-h3 font-semibold text-foreground">{faq.question}</h3>
                <p className="mt-2 text-prose text-foreground">{faq.answer}</p>
              </div>
            ))}
          </div>
        </Container>
      </Section>
    </SiteShell>
  );
}
