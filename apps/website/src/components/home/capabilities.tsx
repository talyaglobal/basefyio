import type { ReactNode } from "react";
import { docsUrl } from "@/lib/public-hosts";
import { Accordion } from "@/ui/accordion";
import { Container } from "@/ui/container";
import { cx } from "@/ui/cx";
import { Glyph, type GlyphName } from "@/ui/glyph";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import {
  AuthSnippet,
  BackupSnippet,
  DatabaseSnippet,
  DocumentSnippet,
  FlowSnippet,
  FunctionSnippet,
  RealtimeSnippet,
  StorageSnippet,
  VectorSnippet,
} from "./capability-snippets";

interface Capability {
  name: string;
  does: string;
  worthKnowing: string;
  docs: string;
}

/*
 * Every cell is checked against the verified fact sheet (redesign-phase1-facts.md): the item it
 * rests on is named in the comment after the row. Nothing goes in "Worth knowing" that the sheet
 * does not list as confirmed or corrected.
 */
const CAPABILITIES: Capability[] = [
  {
    name: "Database",
    does: "Its own database and login role for each project, on a shared server. SQL editor, branches, row level security.",
    worthKnowing: "Statement timeout 60 s on projects created since v5.4.6.",
    docs: "/docs/connect",
  }, // isolation.db.shared-default, limits.role-timeouts, hosting.single-region
  {
    name: "REST API",
    does: "Tables and functions over HTTP: filters, ordering, paging, upsert, rpc.",
    worthKnowing: "At most 1,000 rows per request. JSON only. No OpenAPI description yet.",
    docs: "/docs/api",
  }, // rest.routes, rest.max-rows, rest.formats, rest.no-openapi
  {
    name: "Auth",
    does: "E-mail and password, magic link, anonymous sign-in, 8 OAuth providers, passkeys, TOTP as second factor.",
    worthKnowing: "Each OAuth provider and passkeys are switched on per project.",
    docs: "/docs/auth",
  }, // auth.methods-list, auth.oauth-providers, auth.passkeys, auth.mfa
  {
    name: "Functions",
    does: "Your own TypeScript on the server: webhooks, scheduled jobs, triggers and calls that need a secret key.",
    worthKnowing: "Being opened project by project. Included on every plan, up to its limits.",
    docs: "/docs/functions",
  }, // content/docs/functions.mdx
  {
    name: "Storage",
    does: "Public and private buckets, signed URLs, image transformations, resumable uploads.",
    worthKnowing: "Signed download URLs last 60 s to 7 days.",
    docs: "/docs/storage",
  }, // sto.model, sto.transform, sto.resumable, sto.signed-url
  {
    name: "Realtime",
    does: "Database changes, broadcast and presence over server-sent events.",
    worthKnowing: "Presence lists up to 1,000 members; 4 filters per subscription.",
    docs: "/docs/realtime",
  }, // rt.what, limits.realtime.other
  {
    name: "Document stores",
    does: "Collections of JSON documents next to your tables.",
    worthKnowing: "50 documents per query by default, 1,000 at most; 10 MB per document.",
    docs: "/docs/document-stores",
  }, // col.what, col.limits
  {
    name: "AI and vectors",
    does: "Vector columns and search in your database, embeddings and retrieval with your own provider key.",
    worthKnowing: "You bring the provider key.",
    docs: "/docs/ai",
  }, // ai.pgvector-store, ai.byo-key, ai.rag
  {
    name: "Flows",
    does: "Scheduled and webhook-triggered runs.",
    worthKnowing: "Actions today: log, HTTP request, read-only SQL.",
    docs: "/docs/flows",
  }, // flows.model
  {
    name: "Backups",
    does: "A nightly archive of every active project on every plan, kept 14 days, restored from the dashboard.",
    worthKnowing: "Deleted projects stay in the trash for 24 hours.",
    docs: "/docs/backups",
  }, // backups.auto, backup.restore-self-service, backups.trash
];

/** abs.graphql-cron, auth (no SAML), auth (no SMS codes). */
const NOT_INCLUDED = "GraphQL, database cron, SAML single sign-on, SMS sign-in codes.";


const byName = (name: string) => {
  const c = CAPABILITIES.find((x) => x.name === name);
  if (!c) throw new Error(`No capability named ${name}`);
  return c;
};

interface Cell {
  name: string;
  glyph: GlyphName;
  /** One line under the name: the capability table's "What it does". */
  text: string;
  docs: string;
  /** Column span from lg up, on the 12-column grid. */
  span: string;
  /** Height of the artefact area, so cells in a row line up and the artefact never squeezes. */
  art: string;
  artefact: ReactNode;
}

/**
 * Block 2: the bento. Each cell: glyph, name, one sentence (the table's "What it does"), a docs
 * link, and below a hairline a piece of the real thing. Database and Auth are the tall pair; the
 * rest vary in width. Below lg the cells go two by two, then one by one, each keeping its height.
 */
export async function Capabilities() {
  const cells: Cell[] = [
    {
      name: "Database",
      glyph: "database",
      text: "Its own database and login role for each project, on a shared server. SQL editor, branches, row level security, and a REST API for tables and functions.",
      docs: byName("Database").docs,
      span: "lg:col-span-7",
      art: "min-h-[25rem]",
      artefact: await DatabaseSnippet(),
    },
    {
      name: "Auth",
      glyph: "auth",
      text: byName("Auth").does,
      docs: byName("Auth").docs,
      span: "lg:col-span-5",
      art: "min-h-[25rem]",
      artefact: <AuthSnippet />,
    },
    {
      name: "Functions",
      glyph: "functions",
      text: `${byName("Functions").does} Being opened project by project.`,
      docs: byName("Functions").docs,
      span: "lg:col-span-7",
      art: "min-h-[17rem]",
      artefact: await FunctionSnippet(),
    },
    {
      name: "Storage",
      glyph: "storage",
      text: byName("Storage").does,
      docs: byName("Storage").docs,
      span: "lg:col-span-5",
      art: "min-h-[17rem]",
      artefact: await StorageSnippet(),
    },
    {
      name: "Realtime",
      glyph: "realtime",
      text: byName("Realtime").does,
      docs: byName("Realtime").docs,
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: <RealtimeSnippet />,
    },
    {
      name: "Document stores",
      glyph: "documents",
      text: byName("Document stores").does,
      docs: byName("Document stores").docs,
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: await DocumentSnippet(),
    },
    {
      name: "Backups",
      glyph: "backups",
      text: byName("Backups").does,
      docs: byName("Backups").docs,
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: <BackupSnippet />,
    },
    {
      name: "AI and vectors",
      glyph: "vectors",
      text: byName("AI and vectors").does,
      docs: byName("AI and vectors").docs,
      span: "lg:col-span-7",
      art: "min-h-[14rem]",
      artefact: <VectorSnippet />,
    },
    {
      name: "Flows",
      glyph: "flows",
      text: byName("Flows").does,
      docs: byName("Flows").docs,
      span: "lg:col-span-5",
      art: "min-h-[14rem]",
      artefact: <FlowSnippet />,
    },
  ];

  return (
    <Section
      id="included"
      spacing="default"
      className="bg-subtle pt-16 md:pt-24"
      aria-labelledby="included-title"
      data-home-section="capabilities"
    >
      <Container className="flex flex-col gap-12">
        <SectionHeading
          id="included-title"
          layout="split"
          title="One project, every part of a backend"
          lead="Use the parts you need, from one dashboard, one SDK and one set of keys."
        />

        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-12 lg:gap-5">
          {cells.map((cell) => (
            <li
              key={cell.name}
              className={cx(
                "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background shadow-soft-sm",
                cell.span,
              )}
            >
              <div className="flex flex-col gap-2 p-5 md:p-6">
                <div className="flex items-center gap-2.5">
                  <Glyph name={cell.glyph} size={20} className="text-brand-text" />
                  <h3 className="text-title-sm text-foreground">{cell.name}</h3>
                  <Link href={docsUrl(cell.docs)} variant="quiet" className="ml-auto text-body-sm" aria-label={`${cell.name} docs`}>
                    Docs
                  </Link>
                </div>
                <p className="max-w-[38rem] text-body text-muted-foreground">{cell.text}</p>
              </div>
              <div className={cx("flex-1 border-t border-border bg-subtle p-4 md:p-5", cell.art)}>{cell.artefact}</div>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-6">
          <p className="flex flex-col gap-1 border-l-2 border-border-strong pl-4 md:flex-row md:items-baseline md:gap-3">
            <span className="shrink-0 text-title-sm text-foreground">Not included</span>
            <span className="text-prose text-muted-foreground">{NOT_INCLUDED}</span>
          </p>

          {/* The accordion caps its content at 44rem for prose; the table needs the full width. */}
          <Accordion
            className="[&_details>div]:max-w-none [&_details>div]:pr-0"
            items={[
              {
                id: "limits-by-capability",
                title: "Limits worth knowing, capability by capability",
                content: (
                  <Table
                    caption="Capabilities of a project"
                    density="default"
                    className="[&_td]:align-top [&_th]:align-top"
                    source={{ label: "Pricing and limits, in the docs", href: docsUrl("/docs/pricing-and-limits") }}
                  >
                    <THead>
                      <Tr>
                        <Th>Capability</Th>
                        <Th>What it does</Th>
                        <Th>Worth knowing</Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {CAPABILITIES.map((c) => (
                        <Tr key={c.name}>
                          <Th scope="row" className="whitespace-nowrap">
                            <Link href={docsUrl(c.docs)} variant="quiet">{c.name}</Link>
                          </Th>
                          <Td>{c.does}</Td>
                          <Td>{c.worthKnowing}</Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                ),
              },
            ]}
          />
        </div>
      </Container>
    </Section>
  );
}
