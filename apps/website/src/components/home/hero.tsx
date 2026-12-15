import { ChevronRight } from "lucide-react";
import { padVersion } from "@/lib/version-format";
import NextLink from "next/link";
import { GITHUB_URL, REGION_LINE } from "@/components/site/nav";
import { docsUrl, statusUrl } from "@/lib/public-hosts";
import { formatPlanBytes, formatPlanCount, formatPlanPrice, type ChangelogEntry, type PublicPlan } from "@/lib/platform-data";
import { getPublicApiUrl } from "@/lib/site-url";
import type { PublicStatus } from "@/lib/status-types";
import { Button } from "@/ui/button";
import { CommandPill } from "@/ui/command-pill";
import { Container } from "@/ui/container";
import { Section } from "@/ui/section";
import { Stage } from "@/ui/stage";
import { StatusPill, type ServiceState } from "@/ui/status-pill";
import { Tabs } from "@/ui/tabs";
import { heroShotsReady } from "@/lib/shots";
import { Window } from "@/ui/window";
import { RestView, SqlEditorView, TableEditorView } from "./hero-editor";
import { ProductShot } from "./product-shot";

export interface HeroProps {
  /** The newest changelog entry with a version, or null when the changelog did not answer. */
  release: ChangelogEntry | null;
  changelogUrl: string;
  /** The live Free plan, or null when the plans endpoint did not answer. */
  freePlan: PublicPlan | null;
  /** The live status summary, or null when the status API did not answer. */
  status: PublicStatus | null;
  signupUrl: string;
}

/** The words of the status pill, from the summary's overall state; neutral when there is no summary. */
export function serviceState(status: PublicStatus | null): { state: ServiceState; label: string } {
  switch (status?.overall) {
    case "operational":
      return { state: "operational", label: "All systems operational" };
    case "degraded":
      return { state: "degraded", label: "Some systems degraded" };
    case "down":
      return { state: "outage", label: "Some systems down" };
    default:
      return { state: "unknown", label: "Status unavailable" };
  }
}

/** A real capture of the live dashboard (scripts/evidence/shots.mjs), in its own window. */
function ShotView({ name, alt }: { name: "tables" | "sql" | "rest"; alt: string }) {
  return (
    <Window bare>
      <ProductShot name={name} alt={alt} />
    </Window>
  );
}

const stageLink =
  "rounded-[2px] text-stage-foreground underline decoration-stage-muted/50 decoration-1 underline-offset-[3px] transition-colors duration-fast ease-site hover:decoration-stage-foreground";

/**
 * Block 1. The release chip (live), the headline, the lead beside the actions, and the stage: the
 * project window of a sample project in three views (table editor, SQL editor, REST API) that
 * advance every six seconds, cropped by the stage's bottom strip with the live status, version,
 * licence and region. No response is shown in the REST view: no recording of that request exists
 * yet, and a response is never typed by hand.
 */
export async function Hero({ release, changelogUrl, freePlan, status, signupUrl }: HeroProps) {
  const buildVersion = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  const versionValue = padVersion(release?.version ?? buildVersion ?? "");
  const versionHref = release ? `${changelogUrl}/${release.slug}` : changelogUrl;
  const live = serviceState(status);

  const views = heroShotsReady()
    ? [
        { id: "table", label: "Table editor", content: <ShotView name="tables" alt="The table editor of the sample project todo-app, with the rows of its todos table." /> },
        { id: "sql", label: "SQL editor", content: <ShotView name="sql" alt="The SQL editor of the sample project todo-app with a query and its result." /> },
        { id: "rest", label: "REST API", content: <ShotView name="rest" alt="The REST API page of the sample project todo-app with a request and its response." /> },
      ]
    : [
        { id: "table", label: "Table editor", content: <TableEditorView /> },
        { id: "sql", label: "SQL editor", content: await SqlEditorView() },
        { id: "rest", label: "REST API", content: await RestView({ apiUrl: getPublicApiUrl() }) },
      ];

  return (
    <Section rule={false} className="pb-16 pt-10 md:pb-24 md:pt-16" data-home-section="hero" aria-labelledby="home-title">
      <Container className="flex flex-col">
        {release?.version ? (
          <NextLink
            href={`${changelogUrl}/${release.slug}`}
            className="mb-6 inline-flex h-8 max-w-full items-center gap-2 self-start rounded-[10px] border border-border bg-background pl-1.5 pr-2.5 text-body-sm text-muted-foreground shadow-soft-sm transition-colors duration-fast ease-site hover:border-border-strong hover:text-foreground md:mb-8"
          >
            <span className="inline-flex h-5 shrink-0 items-center rounded-[6px] bg-brand-subtle px-1.5 text-caption tabular-nums text-brand-text">
              v{padVersion(release.version)}
            </span>
            <span className="min-w-0 truncate">{release.title}</span>
            <ChevronRight aria-hidden="true" size={14} strokeWidth={1.75} className="shrink-0" />
          </NextLink>
        ) : null}

        <h1
          id="home-title"
          className="max-w-[15ch] text-balance text-display-sm font-semibold text-foreground md:max-w-none md:text-site-h1 lg:text-display"
        >
          Every project gets <span className="text-brand-text md:block">its own SQL database</span>
        </h1>

        <div className="mt-6 grid grid-cols-1 gap-8 md:mt-8 lg:grid-cols-12 lg:items-end lg:gap-10">
          <p className="max-w-[56ch] text-pretty text-prose-lg text-muted-foreground md:text-lead lg:col-span-6">
            With a REST API, sign-in, file storage, realtime, document stores and vector search on top. Use the hosted
            service in Germany, or run the same code on your own servers.
          </p>
          <div className="flex flex-col gap-4 lg:col-span-6 lg:items-end">
            <div className="flex flex-wrap items-center gap-3 lg:justify-end">
              <Button href={signupUrl} variant="primary" size="lg">
                Start a project
              </Button>
              <Button href={docsUrl()} variant="secondary" size="lg">
                Read the docs
              </Button>
              <CommandPill command="npm install basefyio-js" />
            </div>
            <p className="text-body-sm text-muted-foreground lg:text-right">
              {freePlan
                ? `Free plan: ${formatPlanPrice(freePlan.priceMonthly)}, ${formatPlanCount(freePlan.maxProjects)} projects, ${formatPlanBytes(freePlan.maxDbSizeBytes)} database. No card needed.`
                : "The Free plan needs no card."}
            </p>
          </div>
        </div>
      </Container>

      <Container className="mt-10 md:mt-14">
        <Stage className="flex flex-col">
          <div className="h-[21rem] overflow-hidden px-3 pt-4 sm:px-6 md:h-[31rem] md:px-10 md:pt-8 lg:h-[33rem]">
            <Tabs
              label="Views of a sample project"
              items={views}
              variant="pill"
              tone="stage"
              autoAdvance={6000}
              listClassName="mx-auto"
              panelClassName="pt-4 md:pt-6"
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-stage-line bg-stage-chip px-4 py-3 text-body-sm text-stage-muted md:px-6">
            <StatusPill tone="stage" state={live.state} label={live.label} href={statusUrl()} />
            {versionValue ? (
              <span className="whitespace-nowrap">
                Version{" "}
                <a href={versionHref} className={stageLink}>
                  {versionValue}
                </a>
              </span>
            ) : null}
            <span className="whitespace-nowrap">
              Licence{" "}
              <a href={`${GITHUB_URL}/blob/main/COPYRIGHT.md`} className={stageLink}>
                AGPL-3.0 server, MIT clients
              </a>
            </span>
            <span>Region {REGION_LINE}</span>
          </div>
        </Stage>
      </Container>
    </Section>
  );
}
