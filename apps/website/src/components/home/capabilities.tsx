import { docsUrl } from "@/lib/public-hosts";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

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

/** Block 2: one ruled table, a row per capability, the last row what the product does not have. */
export function Capabilities() {
  return (
    <Section id="included">
      <Container className="flex flex-col gap-6">
        <Heading level={2} size="site-h2">
          What is included, and what is not
        </Heading>
        {/* Below md the four columns would scroll sideways: the same rows as a list instead. */}
        <div className="flex flex-col md:hidden">
          <ul className="flex flex-col border-t-[1.5px] border-foreground">
            {CAPABILITIES.map((c) => (
              <li key={c.name} className="flex flex-col gap-1 border-b border-border py-4">
                <Heading level={3} size="title-sm">
                  {c.name}
                </Heading>
                <p className="text-body text-foreground">{c.does}</p>
                <p className="text-body text-muted-foreground">{c.worthKnowing}</p>
                <p className="text-body">
                  <Link href={docsUrl(c.docs)}>{c.name} docs</Link>
                </p>
              </li>
            ))}
            <li className="flex flex-col gap-1 border-b border-border py-4">
              <Heading level={3} size="title-sm">
                Not included
              </Heading>
              <p className="text-body text-foreground">{NOT_INCLUDED}</p>
            </li>
          </ul>
          <p className="pt-2 text-body-sm text-muted-foreground">
            Source: <Link href={docsUrl("/docs/pricing-and-limits")}>Pricing and limits, in the docs</Link>
          </p>
        </div>
        <div className="hidden md:block">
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
              <Th>Docs</Th>
            </Tr>
          </THead>
          <TBody>
            {CAPABILITIES.map((c) => (
              <Tr key={c.name}>
                <Th scope="row" className="whitespace-nowrap">
                  {c.name}
                </Th>
                <Td>{c.does}</Td>
                <Td>{c.worthKnowing}</Td>
                <Td>
                  <Link href={docsUrl(c.docs)} aria-label={`${c.name} docs`}>
                    Docs
                  </Link>
                </Td>
              </Tr>
            ))}
            <Tr>
              <Th scope="row" className="whitespace-nowrap">
                Not included
              </Th>
              <Td colSpan={3}>{NOT_INCLUDED}</Td>
            </Tr>
          </TBody>
        </Table>
        </div>
      </Container>
    </Section>
  );
}
