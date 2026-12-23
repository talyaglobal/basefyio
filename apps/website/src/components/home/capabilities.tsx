import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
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

/** A row of the capability table: its words are home.capabilities.items.<id>. */
interface Capability {
  id: "database" | "restApi" | "auth" | "functions" | "storage" | "realtime" | "documents" | "vectors" | "flows" | "backups";
  docs: string;
}

/*
 * Every cell is checked against the verified fact sheet (redesign-phase1-facts.md): the item it
 * rests on is named in the comment after the row. Nothing goes in "Worth knowing" that the sheet
 * does not list as confirmed or corrected.
 */
const CAPABILITIES: Capability[] = [
  { id: "database", docs: "/docs/connect" }, // isolation.db.shared-default, limits.role-timeouts, hosting.single-region
  { id: "restApi", docs: "/docs/api" }, // rest.routes, rest.max-rows, rest.formats, rest.no-openapi
  { id: "auth", docs: "/docs/auth" }, // auth.methods-list, auth.oauth-providers, auth.passkeys, auth.mfa
  { id: "functions", docs: "/docs/functions" }, // content/docs/functions.mdx
  { id: "storage", docs: "/docs/storage" }, // sto.model, sto.transform, sto.resumable, sto.signed-url
  { id: "realtime", docs: "/docs/realtime" }, // rt.what, limits.realtime.other
  { id: "documents", docs: "/docs/document-stores" }, // col.what, col.limits
  { id: "vectors", docs: "/docs/ai" }, // ai.pgvector-store, ai.byo-key, ai.rag
  { id: "flows", docs: "/docs/flows" }, // flows.model
  { id: "backups", docs: "/docs/backups" }, // backups.auto, backup.restore-self-service, backups.trash
];

const docsOf = (id: Capability["id"]) => {
  const c = CAPABILITIES.find((x) => x.id === id);
  if (!c) throw new Error(`No capability named ${id}`);
  return c.docs;
};

interface Cell {
  id: Capability["id"];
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
  const t = await getTranslations("home.capabilities");
  const cells: Cell[] = [
    {
      id: "database",
      glyph: "database",
      text: t("databaseCell"),
      docs: docsOf("database"),
      span: "lg:col-span-7",
      art: "min-h-[25rem]",
      artefact: await DatabaseSnippet(),
    },
    {
      id: "auth",
      glyph: "auth",
      text: t("items.auth.does"),
      docs: docsOf("auth"),
      span: "lg:col-span-5",
      art: "min-h-[25rem]",
      artefact: <AuthSnippet />,
    },
    {
      id: "functions",
      glyph: "functions",
      text: t("functionsCell"),
      docs: docsOf("functions"),
      span: "lg:col-span-7",
      art: "min-h-[17rem]",
      artefact: await FunctionSnippet(),
    },
    {
      id: "storage",
      glyph: "storage",
      text: t("items.storage.does"),
      docs: docsOf("storage"),
      span: "lg:col-span-5",
      art: "min-h-[17rem]",
      artefact: await StorageSnippet(),
    },
    {
      id: "realtime",
      glyph: "realtime",
      text: t("items.realtime.does"),
      docs: docsOf("realtime"),
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: <RealtimeSnippet />,
    },
    {
      id: "documents",
      glyph: "documents",
      text: t("items.documents.does"),
      docs: docsOf("documents"),
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: await DocumentSnippet(),
    },
    {
      id: "backups",
      glyph: "backups",
      text: t("items.backups.does"),
      docs: docsOf("backups"),
      span: "lg:col-span-4",
      art: "min-h-[15rem]",
      artefact: <BackupSnippet />,
    },
    {
      id: "vectors",
      glyph: "vectors",
      text: t("items.vectors.does"),
      docs: docsOf("vectors"),
      span: "lg:col-span-7",
      art: "min-h-[14rem]",
      artefact: <VectorSnippet />,
    },
    {
      id: "flows",
      glyph: "flows",
      text: t("items.flows.does"),
      docs: docsOf("flows"),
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
          title={t("title")}
          lead={t("lead")}
        />

        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-12 lg:gap-5">
          {cells.map((cell) => (
            <li
              key={cell.id}
              className={cx(
                "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background shadow-soft-sm",
                cell.span,
              )}
            >
              <div className="flex flex-col gap-2 p-5 md:p-6">
                <div className="flex items-center gap-2.5">
                  <Glyph name={cell.glyph} size={20} className="text-brand-text" />
                  <h3 className="text-title-sm text-foreground">{t(`items.${cell.id}.name`)}</h3>
                  <Link href={docsUrl(cell.docs)} variant="quiet" className="ml-auto text-body-sm" aria-label={t("docsLinkLabel", { name: t(`items.${cell.id}.name`) })}>
                    {t("docsLink")}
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
            <span className="shrink-0 text-title-sm text-foreground">{t("notIncludedTitle")}</span>
            <span className="text-prose text-muted-foreground">{t("notIncluded")}</span>
          </p>

          {/* The accordion caps its content at 44rem for prose; the table needs the full width. */}
          <Accordion
            className="[&_details>div]:max-w-none [&_details>div]:pr-0"
            items={[
              {
                id: "limits-by-capability",
                title: t("limitsTitle"),
                content: (
                  <Table
                    caption={t("tableCaption")}
                    density="default"
                    className="[&_td]:align-top [&_th]:align-top"
                    source={{ label: t("tableSource"), href: docsUrl("/docs/pricing-and-limits") }}
                  >
                    <THead>
                      <Tr>
                        <Th>{t("columns.capability")}</Th>
                        <Th>{t("columns.does")}</Th>
                        <Th>{t("columns.worthKnowing")}</Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {CAPABILITIES.map((c) => (
                        <Tr key={c.id}>
                          <Th scope="row" className="whitespace-nowrap">
                            <Link href={docsUrl(c.docs)} variant="quiet">{t(`items.${c.id}.name`)}</Link>
                          </Th>
                          <Td>{t(`items.${c.id}.does`)}</Td>
                          <Td>{t(`items.${c.id}.worthKnowing`)}</Td>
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
