import { ChevronRight } from "lucide-react";
import { externalLinkProps } from "@/lib/external-link";
import { Partners } from "./partners";
import { padVersion } from "@/lib/version-format";
import NextLink from "next/link";
import { GITHUB_URL } from "@/components/site/nav";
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
import { hasShot, heroShotsReady, type ShotName } from "@/lib/shots";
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

/** One slide of the hero slider: a real capture of the live dashboard in its own window, and what it means for a customer. */
interface Slide {
  id: string;
  label: string;
  shot: ShotName;
  alt: string;
  title: string;
  text: string;
}

/*
 * The slides, in the order a customer meets the product: the data first, then who may reach it,
 * then what keeps it safe. Every picture is a capture of the demo project todo-app
 * (scripts/evidence/shots.mjs); the words say only what the page in the picture does.
 */
const SLIDES: Slide[] = [
  {
    id: "table",
    label: "Tables",
    shot: "tables",
    alt: "The table editor of the sample project todo-app, with the rows of its todos table.",
    title: "Your data as a table",
    text: "Browse, edit and add rows like a spreadsheet. Underneath it is a real SQL database.",
  },
  {
    id: "sql",
    label: "SQL",
    shot: "sql",
    alt: "The SQL editor of the sample project todo-app with a query and its result.",
    title: "Full SQL, right in the browser",
    text: "Write a query, run it and read the result. No client to install, no connection to set up.",
  },
  {
    id: "rest",
    label: "REST API",
    shot: "rest",
    alt: "The REST API page of the sample project todo-app with a request and its response.",
    title: "An API for every table",
    text: "Each table is readable and writable over REST the moment you create it. Nothing to build or deploy.",
  },
  {
    id: "auth",
    label: "Auth",
    shot: "auth",
    alt: "The sign-in providers page of the sample project todo-app, with Google, Microsoft, Apple, GitHub and GitLab.",
    title: "Sign-in built in",
    text: "Users, sessions and social providers come with every project. Switch a provider on and your app can use it.",
  },
  {
    id: "storage",
    label: "Storage",
    shot: "storage",
    alt: "A storage bucket of the sample project todo-app with three uploaded files.",
    title: "Files next to your data",
    text: "Keep uploads in buckets, private or public, and share a file with a link when you need to.",
  },
  {
    id: "realtime",
    label: "Realtime",
    shot: "realtime",
    alt: "The realtime page of the sample project todo-app, with the todos table switched on and the live events view.",
    title: "Changes as they happen",
    text: "Switch a table on and your app hears every insert, update and delete, with row-level security applied.",
  },
  {
    id: "backup",
    label: "Backups",
    shot: "backup",
    alt: "The backup and export page of the sample project todo-app, with backup health and the export options.",
    title: "Backups you can restore",
    text: "Nightly backups are copied off the server, and you can export your database, users and files whenever you like.",
  },
  {
    id: "advisors",
    label: "Advisors",
    shot: "advisors",
    alt: "The advisors page of the sample project todo-app, with a security finding and its suggested fix.",
    title: "Checks before problems start",
    text: "Advisors read your schema for security and speed issues and hand you the SQL to fix each one.",
  },
];

/** A real capture of the live dashboard (scripts/evidence/shots.mjs), in its own window, with its caption. */
function SlideView({ slide }: { slide: Slide }) {
  return (
    <figure className="m-0">
      <Window bare>
        {/* A fixed frame, so the stage keeps its height from slide to slide; a taller capture is cropped at the foot. */}
        <ProductShot name={slide.shot} alt={slide.alt} className="aspect-[2208/1012]" />
      </Window>
      <figcaption className="mx-auto mt-4 min-h-[9rem] max-w-[64ch] text-center sm:min-h-[6.5rem] md:mt-5 md:min-h-[5.5rem]">
        <p className="text-lead font-semibold text-stage-foreground">{slide.title}</p>
        <p className="mt-1 text-pretty text-body text-stage-muted">{slide.text}</p>
      </figcaption>
    </figure>
  );
}

const stageLink =
  "rounded-[2px] text-stage-foreground underline decoration-stage-muted/50 decoration-1 underline-offset-[3px] transition-colors duration-fast ease-site hover:decoration-stage-foreground";

/**
 * Block 1. The release chip (live), the headline, the lead beside the actions, and the stage: the
 * project window of a sample project as a feature slider (nine real dashboard captures with a short caption
 * each, with previous and next buttons) that advances every nine seconds until the reader takes over, cropped by the stage's bottom strip with the live status, version,
 * licence and region. No response is shown in the REST view: no recording of that request exists
 * yet, and a response is never typed by hand.
 */
export async function Hero({ release, changelogUrl, freePlan, status, signupUrl }: HeroProps) {
  const buildVersion = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  const versionValue = padVersion(release?.version ?? buildVersion ?? "");
  const versionHref = release ? `${changelogUrl}/${release.slug}` : changelogUrl;
  const live = serviceState(status);

  const views = heroShotsReady()
    ? SLIDES.filter((s) => hasShot(s.shot)).map((s) => ({ id: s.id, label: s.label, content: <SlideView slide={s} /> }))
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

        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-12 lg:gap-10">
          <div className="flex flex-col gap-6 md:gap-8 lg:col-span-7">
            <h1
              id="home-title"
              className="max-w-[15ch] text-balance text-display font-semibold text-foreground md:max-w-none"
            >
              Every project gets <span className="text-brand-text md:block">its own SQL database</span>
            </h1>
            <p className="max-w-[56ch] text-pretty text-prose-lg text-muted-foreground md:text-lead">
              With a REST API, sign-in, file storage, realtime, document stores and vector search on top. Use the hosted
              service, or run the same code on your own servers.
            </p>
          </div>
          {/* Right column: what the Free plan gives, then the two actions, then the install command at the same width. */}
          <div className="flex flex-col gap-5 lg:col-span-5 lg:justify-end lg:pb-1">
            {freePlan ? (
              <dl className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-background text-body shadow-soft-sm">
                <div className="px-4 py-3">
                  <dt className="text-body-sm text-muted-foreground">Free plan</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums text-foreground">{formatPlanPrice(freePlan.priceMonthly)}</dd>
                </div>
                <div className="px-4 py-3">
                  <dt className="text-body-sm text-muted-foreground">Includes</dt>
                  <dd className="mt-0.5 font-semibold text-foreground">
                    {formatPlanCount(freePlan.maxProjects)} projects
                    <span className="block text-body-sm font-normal text-muted-foreground">{formatPlanBytes(freePlan.maxDbSizeBytes)} database</span>
                  </dd>
                </div>
                <div className="px-4 py-3">
                  <dt className="text-body-sm text-muted-foreground">Card</dt>
                  <dd className="mt-0.5 font-semibold text-foreground">Not needed</dd>
                </div>
              </dl>
            ) : (
              <p className="rounded-lg border border-border bg-background px-4 py-3 text-body font-medium text-foreground shadow-soft-sm">The Free plan needs no card.</p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Button href={signupUrl} variant="primary" size="lg" className="w-full">
                Start a project
              </Button>
              <Button href={docsUrl()} variant="secondary" size="lg" className="w-full">
                Read the docs
              </Button>
            </div>
            <CommandPill command="npm install basefyio-js" className="w-full" />
          </div>
        </div>
      </Container>

      <Partners />

      <Container className="mt-8 md:mt-10">
        <Stage className="flex flex-col">
          <div className={heroShotsReady() ? "px-3 py-4 sm:px-6 md:px-10 md:pb-8 md:pt-8" : "h-[21rem] overflow-hidden px-3 pt-4 sm:px-6 md:h-[31rem] md:px-10 md:pt-8 lg:h-[33rem]"}>
            <Tabs
              label="Features of a sample project"
              items={views}
              variant="pill"
              tone="stage"
              autoAdvance={9000}
              arrows={heroShotsReady()}
              listClassName={heroShotsReady() ? undefined : "mx-auto"}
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
              <a href={`${GITHUB_URL}/blob/main/COPYRIGHT.md`} {...externalLinkProps(GITHUB_URL)} className={stageLink}>
                AGPL-3.0 server, MIT clients
              </a>
            </span>
          </div>
        </Stage>
      </Container>
    </Section>
  );
}
