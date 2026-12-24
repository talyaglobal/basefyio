import { ChevronRight } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { Translator } from "@/i18n/translator";
import { externalLinkProps } from "@/lib/external-link";
import { Partners } from "./partners";
import { padVersion } from "@/lib/version-format";
import { cappedCount } from "@/lib/plan-count";
import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { GITHUB_URL } from "@/components/site/nav";
import { statusUrl } from "@/lib/public-hosts";
import { formatPlanBytes, formatPlanCount, formatPlanPrice, releaseLanguage, type ChangelogEntry, type PublicPlan } from "@/lib/platform-data";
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
export function serviceState(status: PublicStatus | null, t: Translator<"home.status">): { state: ServiceState; label: string } {
  switch (status?.overall) {
    case "operational":
      return { state: "operational", label: t("operational") };
    case "degraded":
      return { state: "degraded", label: t("degraded") };
    case "down":
      return { state: "outage", label: t("down") };
    default:
      return { state: "unknown", label: t("unknown") };
  }
}

/**
 * One slide of the hero slider: a real capture of the live dashboard in its own window, and what it
 * means for a customer. Its words are home.hero.slides.<id>; `name` is a tab label that no language translates.
 */
type Slide = { shot: ShotName } & ({ id: "table" | "auth" | "storage" | "realtime" | "backup" | "advisors"; name?: never } | { id: "sql" | "rest"; name: string });

/*
 * The slides, in the order a customer meets the product: the data first, then who may reach it,
 * then what keeps it safe. Every picture is a capture of the demo project todo-app
 * (scripts/evidence/shots.mjs); the words say only what the page in the picture does.
 */
const SLIDES: Slide[] = [
  { id: "table", shot: "tables" },
  { id: "sql", shot: "sql", name: "SQL" },
  { id: "rest", shot: "rest", name: "REST API" },
  { id: "auth", shot: "auth" },
  { id: "storage", shot: "storage" },
  { id: "realtime", shot: "realtime" },
  { id: "backup", shot: "backup" },
  { id: "advisors", shot: "advisors" },
];

/** A real capture of the live dashboard (scripts/evidence/shots.mjs), in its own window, with its caption. */
function SlideView({ slide, t }: { slide: Slide; t: Translator<"home.hero"> }) {
  return (
    <figure className="m-0">
      <Window bare>
        {/* A fixed frame, so the stage keeps its height from slide to slide; a taller capture is cropped at the foot. */}
        <ProductShot name={slide.shot} alt={t(`slides.${slide.id}.alt`)} className="aspect-[2208/1012]" />
      </Window>
      <figcaption className="mx-auto mt-4 min-h-[9rem] max-w-[64ch] text-center sm:min-h-[6.5rem] md:mt-5 md:min-h-[5.5rem]">
        <p className="text-lead font-semibold text-stage-foreground">{t(`slides.${slide.id}.title`)}</p>
        <p className="mt-1 text-pretty text-body text-stage-muted">{t(`slides.${slide.id}.text`)}</p>
      </figcaption>
    </figure>
  );
}

/** The Free plan in a sentence. A plan without a project limit cannot be counted, so it has its own message. */
function freePlanLine(plan: PublicPlan, t: Translator<"home.hero">, pricing: Translator<"pricing">, locale: string): string {
  const price = formatPlanPrice(plan.priceMonthly, locale);
  const database = formatPlanBytes(plan.maxDbSizeBytes, pricing, locale);
  const projects = formatPlanCount(plan.maxProjects, pricing, locale);
  const count = cappedCount(projects, plan.maxProjects);
  return count === null
    ? t("freePlanUncapped", { price, projects, database })
    : t("freePlan", { price, projects: count, database });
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
  const t = await getTranslations("home.hero");
  const common = await getTranslations("home.common");
  const pricing = await getTranslations("pricing");
  const live = serviceState(status, await getTranslations("home.status"));

  const views = heroShotsReady()
    ? SLIDES.filter((s) => hasShot(s.shot)).map((s) => ({ id: s.id, label: s.name === undefined ? t(`slides.${s.id}.label`) : s.name, content: <SlideView slide={s} t={t} /> }))
    : [
        { id: "table", label: t("views.table"), content: <TableEditorView /> },
        { id: "sql", label: t("views.sql"), content: await SqlEditorView() },
        { id: "rest", label: "REST API", content: await RestView({ apiUrl: getPublicApiUrl() }) },
      ];

  return (
    <Section rule={false} className="pb-16 pt-10 md:pb-24 md:pt-16" data-home-section="hero" aria-labelledby="home-title">
      <Container className="flex flex-col">
        {release?.version ? (
          <LocaleLink
            href={`${changelogUrl}/${release.slug}`}
            className="mb-6 inline-flex h-8 max-w-full items-center gap-2 self-start rounded-[10px] border border-border bg-background pl-1.5 pr-2.5 text-body-sm text-muted-foreground shadow-soft-sm transition-colors duration-fast ease-site hover:border-border-strong hover:text-foreground md:mb-8"
          >
            <span className="inline-flex h-5 shrink-0 items-center rounded-[6px] bg-brand-subtle px-1.5 text-caption tabular-nums text-brand-text">
              v{padVersion(release.version)}
            </span>
            <span className="min-w-0 truncate" {...releaseLanguage(release, await getLocale())}>{release.title}</span>
            <ChevronRight aria-hidden="true" size={14} strokeWidth={1.75} className="shrink-0" />
          </LocaleLink>
        ) : null}

        {/* From lg on two rows: the action beside the title's first line, the Free plan on the first line of the lead. */}
        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-12 lg:gap-x-10 lg:gap-y-8">
          <div className="flex flex-col gap-6 md:gap-8 lg:contents">
            <h1
              id="home-title"
              className="max-w-[15ch] text-balance text-display font-semibold text-foreground md:max-w-none lg:col-span-7 lg:row-start-1"
            >
              {/* In Chinese the accent is a line of its own on a phone too: run on, it breaks inside a word. */}
              {t.rich("title", { accent: (words) => <span className="text-brand-text md:block [&:lang(zh)]:block">{words}</span> })}
            </h1>
            <p className="max-w-[56ch] text-pretty text-prose-lg text-muted-foreground md:text-lead lg:col-span-7 lg:row-start-2 lg:self-baseline">
              {t("lead")}
            </p>
          </div>
          <div className="flex flex-col gap-4 lg:contents">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap lg:col-span-5 lg:row-start-1 lg:self-start lg:pt-2 lg:max-xl:flex-col lg:max-xl:flex-nowrap">
              <CommandPill command="npm install basefyio-js" shape="control" className="min-w-0 sm:flex-auto lg:max-xl:flex-none" />
              <Button href={signupUrl} variant="primary" size="lg">
                {common("start")}
              </Button>
            </div>
            <p className="text-body text-muted-foreground lg:col-span-5 lg:row-start-2 lg:self-baseline">
              {freePlan ? freePlanLine(freePlan, t, pricing, await getLocale()) : t("freePlanNoCard")}
            </p>
          </div>
        </div>
      </Container>

      <Container className="mt-8 md:mt-10">
        <Stage className="flex flex-col">
          <div className={heroShotsReady() ? "px-3 py-4 sm:px-6 md:px-10 md:pb-8 md:pt-8" : "h-[21rem] overflow-hidden px-3 pt-4 sm:px-6 md:h-[31rem] md:px-10 md:pt-8 lg:h-[33rem]"}>
            <Tabs
              label={t("tabsLabel")}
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
                {t.rich("version", {
                  version: versionValue,
                  link: (words) => (
                    <LocaleAnchor href={versionHref} className={stageLink}>
                      {words}
                    </LocaleAnchor>
                  ),
                })}
              </span>
            ) : null}
            {/* May wrap on a phone: a longer language does not fit on one line there. */}
            <span className="whitespace-nowrap max-sm:whitespace-normal">
              {t.rich("licence", {
                link: (words) => (
                  <a href={`${GITHUB_URL}/blob/main/COPYRIGHT.md`} {...externalLinkProps(GITHUB_URL)} className={stageLink}>
                    {words}
                  </a>
                ),
              })}
            </span>
          </div>
        </Stage>
      </Container>

      <Partners />
    </Section>
  );
}
