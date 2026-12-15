import { shotSourceLine } from "@/lib/shots";
import { getAppPortalUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Section } from "@/ui/section";
import { Tabs } from "@/ui/tabs";
import { ProductShot } from "./product-shot";

const VIEWS = [
  {
    id: "tables",
    label: "Table editor",
    alt: "The table editor of a test project: the list of tables on the left, the rows of the selected table on the right.",
  },
  {
    id: "sql",
    label: "SQL editor",
    alt: "The SQL editor of a test project: a query on information_schema and its result grid.",
  },
  {
    id: "overview",
    label: "Project overview",
    alt: "The overview page of a test project: status, last import, integrations, data snapshot and resources.",
  },
] as const;

/**
 * The product band (navy): the dashboard as it is, three screenshots behind tabs, captured from
 * the live dashboard with scripts/evidence/shots.mjs; the source line names version and date.
 */
export function Showcase() {
  return (
    <Section tone="navy" spacing="spacious" id="dashboard" aria-labelledby="dashboard-title">
      <Container className="flex flex-col gap-8">
        <div className="grid gap-4 lg:grid-cols-12 lg:items-end lg:gap-10">
          <div className="flex flex-col gap-3 lg:col-span-6">
            <span aria-hidden="true" className="block h-1 w-10 rounded-[2px] bg-gold" />
            <Heading level={2} size="site-h2" id="dashboard-title">
              The dashboard, <span className="text-brand-text">as it ships today</span>
            </Heading>
          </div>
          <Lead className="lg:col-span-6">
            Tables, queries and the project at a glance, in one place. Sign in at{" "}
            <a href={getAppPortalUrl()} className="text-link underline decoration-1 underline-offset-[3px] hover:decoration-2">
              the dashboard
            </a>{" "}
            to see your own.
          </Lead>
        </div>
        <Tabs
          label="Dashboard views"
          items={VIEWS.map((v) => ({
            id: v.id,
            label: v.label,
            content: <ProductShot name={v.id} alt={v.alt} />,
          }))}
        />
        <p className="text-body-sm text-muted-foreground">{shotSourceLine("tables")} Test project, no customer data.</p>
      </Container>
    </Section>
  );
}
