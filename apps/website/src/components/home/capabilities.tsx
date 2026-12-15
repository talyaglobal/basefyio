import { ArchiveRestore, Braces, ChartScatter, Database, FolderOpen, KeyRound, Radio, Workflow } from "lucide-react";
import {
  AuthArt,
  BackupsArt,
  DatabaseArt,
  DocumentsArt,
  FlowsArt,
  RealtimeArt,
  StorageArt,
  VectorsArt,
} from "@/components/illustrations";
import { docsUrl } from "@/lib/public-hosts";
import { Container } from "@/ui/container";
import { Details } from "@/ui/details";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { FeatureCard, type FeatureCardProps } from "./feature-card";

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
    worthKnowing: "Statement timeout 60 s on projects created since v5.4.6. One region: eu-central.",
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

/** abs.edge-functions, abs.graphql-cron, auth (no SAML), auth (no SMS codes). */
const NOT_INCLUDED = "Edge functions, GraphQL, database cron, SAML single sign-on, SMS sign-in codes.";

/**
 * The cards: one per capability, each sentence the "What it does" cell of the table above (REST
 * API rides on the Database card, as its own row does in the table). The rhythm alternates tinted
 * and plain cards; Database spans two columns.
 */
const CARDS: Array<Omit<FeatureCardProps, "docsHref"> & { docs: string }> = [
  {
    title: "Database",
    icon: Database,
    art: DatabaseArt,
    tone: "tint",
    wide: true,
    text: "Its own database and login role for each project, on a shared server.",
    points: [
      "SQL editor, branches, row level security",
      "REST API for tables and functions: filters, ordering, paging, upsert, rpc",
    ],
    docs: "/docs/connect",
  },
  { title: "Auth", icon: KeyRound, art: AuthArt, docs: "/docs/auth", text: CAPABILITIES[2].does },
  { title: "Storage", icon: FolderOpen, art: StorageArt, docs: "/docs/storage", text: CAPABILITIES[3].does },
  { title: "Realtime", icon: Radio, art: RealtimeArt, tone: "tint", docs: "/docs/realtime", text: CAPABILITIES[4].does },
  { title: "Document stores", icon: Braces, art: DocumentsArt, docs: "/docs/document-stores", text: CAPABILITIES[5].does },
  { title: "AI and vectors", icon: ChartScatter, art: VectorsArt, tone: "tint", docs: "/docs/ai", text: CAPABILITIES[6].does },
  { title: "Flows", icon: Workflow, art: FlowsArt, docs: "/docs/flows", text: CAPABILITIES[7].does },
  { title: "Backups", icon: ArchiveRestore, art: BackupsArt, tone: "tint", docs: "/docs/backups", text: CAPABILITIES[8].does },
];

/**
 * Block 2: a card per capability (name, one sentence, docs, an illustration of the idea), the
 * line of what is not included, and the full table with the limits worth knowing behind a
 * disclosure (native <details>: no JavaScript, and the text stays findable).
 */
export function Capabilities() {
  return (
    <Section id="included" spacing="spacious">
      <Container className="flex flex-col gap-10">
        <div className="grid gap-4 lg:grid-cols-12 lg:items-end lg:gap-10">
          <Heading level={2} size="site-h2" className="lg:col-span-6">
            What is included, <span className="text-brand-text">and what is not</span>
          </Heading>
          <Lead className="lg:col-span-6">
            The parts of a project, what each one does, and where its docs are. The limits of each part are in the
            table below the cards.
          </Lead>
        </div>

        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 lg:gap-5">
          {CARDS.map(({ docs, ...card }) => (
            <FeatureCard key={card.title} {...card} docsHref={docsUrl(docs)} />
          ))}
        </ul>

        <div className="flex flex-col gap-2 rounded-[8px] border border-border px-6 py-4 md:flex-row md:items-baseline md:gap-6">
          <Heading level={3} size="title-sm" className="shrink-0">
            Not included
          </Heading>
          <p className="text-prose text-muted-foreground">{NOT_INCLUDED}</p>
        </div>

        <Details summary="Limits worth knowing, capability by capability" className="border-t">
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
                    <Link href={docsUrl(c.docs)}>{c.name}</Link>
                  </Th>
                  <Td>{c.does}</Td>
                  <Td>{c.worthKnowing}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Details>
      </Container>
    </Section>
  );
}
