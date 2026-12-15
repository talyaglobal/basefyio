import { shotSourceLine } from "@/lib/shots";
import { getAppPortalUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { Tabs } from "@/ui/tabs";
import { Window } from "@/ui/window";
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
 * Block 4, the product band (navy): the dashboard as it is, three screenshots behind pill tabs,
 * each in a window. They are captured from the live dashboard with scripts/evidence/shots.mjs;
 * the source line names the version and the date.
 */
export function Showcase() {
  return (
    <Section tone="navy" spacing="spacious" id="dashboard" aria-labelledby="dashboard-title" data-home-section="showcase">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading
          id="dashboard-title"
          layout="split"
          title="The dashboard, as it ships today"
          lead={
            <>
              Tables, queries and the project at a glance, in one place. Sign in at{" "}
              <a href={getAppPortalUrl()} className="text-link underline decoration-1 underline-offset-[3px] hover:decoration-2">
                the dashboard
              </a>{" "}
              to see your own.
            </>
          }
        />
        <Tabs
          label="Dashboard views"
          variant="pill"
          tone="stage"
          panelClassName="pt-6 md:pt-8"
          items={VIEWS.map((v) => ({
            id: v.id,
            label: v.label,
            content: (
              <figure className="flex flex-col gap-3">
                <Window bare>
                  <ProductShot name={v.id} alt={v.alt} />
                </Window>
                <figcaption className="text-body-sm text-muted-foreground">
                  {shotSourceLine(v.id)} Test project, no customer data.
                </figcaption>
              </figure>
            ),
          }))}
        />
      </Container>
    </Section>
  );
}
