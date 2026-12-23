import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import {
  Block,
  Measure,
  PageHeader,
  TableSurface,
} from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { aboutPageSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { docsUrl } from "@/lib/public-hosts";
import { ENTERPRISE_PRICE_PHRASE, PLAN, PRO_PRICE_PHRASE } from "@/lib/content/plan-facts";
import { ABOUT_UPDATED } from "@/lib/seo/dates";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, Td, Th, Tr } from "@/ui/table";

const TITLE = "About basefyio";
const DESCRIPTION =
  "basefyio is an open-source backend platform from Talya Smart: its own SQL database, auth, storage and a REST API for every project. Who it is for and how to reach us.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/about",
    title: TITLE,
    description: DESCRIPTION,
  });
}

export default async function AboutPage() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/about`;

  const facts: Array<[string, string]> = [
    ["Name", "basefyio (website: basefyio.com)"],
    ["Made by", "Talya Smart"],
    ["Licenses", "Server and dashboard AGPL-3.0-or-later, SDK and CLI MIT"],
    ["Hosting", "Hosted by basefyio, or your own servers"],
    [
      "Free plan",
      `${PLAN.free.price}, ${PLAN.free.projects}, ${PLAN.free.database}, ${PLAN.free.fileStorage} (limits apply per organization)`,
    ],
    [
      "Paid plans",
      `Pro ${PRO_PRICE_PHRASE}; Enterprise ${ENTERPRISE_PRICE_PHRASE}`,
    ],
    ["Status", "Generally available"],
  ];

  return (
    <SiteShell>
      <JsonLd data={aboutPageSchema(url, base)} />
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "About", url },
          ]}
        />
        <PageHeader
          title="About basefyio"
          lead="basefyio is a backend-as-a-service platform for developers. Every project gets its own SQL database, an isolated authentication realm, S3-compatible object storage and an auto-generated REST API, and the whole platform can run on your own infrastructure."
        >
          <p className="mt-4 max-w-[42rem] text-prose text-muted-foreground">
            The product&apos;s website is basefyio.com. It is not related to
            sites with similar names such as basefy.io.
          </p>
        </PageHeader>

        <Block title="Facts at a glance" first>
          <TableSurface>
            <Table
              caption="basefyio at a glance"
              density="default"
              source={{ label: "Pricing", href: "/pricing" }}
              sourceDate={ABOUT_UPDATED}
            >
              <TBody>
                {facts.map(([label, value]) => (
                  <Tr key={label}>
                    <Th scope="row" className="w-[28%]">
                      {label}
                    </Th>
                    <Td>{value}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableSurface>
        </Block>

        <Block title="What it is">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                basefyio is a multi-tenant platform: one installation manages
                many projects, each isolated from the others. Besides the
                database, auth, storage and REST API, it includes realtime
                change events, automation flows, AI search (embeddings and RAG
                queries), an App Builder that turns a spreadsheet into tables, a
                dashboard with a SQL editor, a JavaScript/TypeScript SDK and a
                command-line tool. The product is generally available.
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title="Who it is for">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                Developers and small teams who want a backend without building
                authentication, storage and an API themselves, and who care
                about owning where their data runs. See{" "}
                <Link href="/use-cases">use cases</Link> and the{" "}
                <Link href="/guides/best-backend-database-for-startups">
                  guide to choosing a backend for a startup
                </Link>
                , or compare basefyio with{" "}
                <Link href="/compare">other platforms</Link>.
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title="Who builds it">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                basefyio is developed and operated by Talya Smart. The server
                and dashboard are open source under AGPL-3.0-or-later; the
                client SDK and CLI are MIT-licensed. The source is on{" "}
                <Link href="https://github.com/talyaglobal/basefyio" newTab>
                  GitHub
                </Link>
                .
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title="Contact">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                Email{" "}
                <Link href="mailto:support@talyasmart.com">
                  support@talyasmart.com
                </Link>
                . Documentation is at <Link href={docsUrl()}>the docs</Link>,
                and service health is on the{" "}
                <Link href="/status">status page</Link>. Legal:{" "}
                <Link href="/privacy">privacy</Link> and{" "}
                <Link href="/terms">terms</Link>.
              </p>
            </Prose>
          </Measure>
        </Block>
      </Container>
    </SiteShell>
  );
}
