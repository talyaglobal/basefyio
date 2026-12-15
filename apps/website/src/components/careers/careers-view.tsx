import { SiteShell } from "@/components/site-shell";
import { CareerFacts } from "@/components/careers/career-facts";
import { HeroWindow } from "@/components/careers/hero-window";
import { OpenApplicationCard } from "@/components/careers/open-application-card";
import { RoleList } from "@/components/careers/role-list";
import { JsonLd } from "@/components/seo/json-ld";
import { siteNav, GITHUB_URL } from "@/components/site/nav";
import { docsUrl, statusUrl } from "@/lib/public-hosts";
import type { ChangelogReading, PostingsReading } from "@/lib/platform-data";
import type { PublicStatus } from "@/lib/status-types";
import { breadcrumbSchema } from "@/lib/seo/json-ld";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Glyph, type GlyphName } from "@/ui/glyph";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";

const PRINCIPLES: Array<{ glyph: GlyphName; title: string; text: string; proof: { label: string; href: (nav: ReturnType<typeof siteNav>) => string } }> = [
  {
    glyph: "changelog",
    title: "Ship small and often",
    text: "Changes go out in small steps, and each one is written up for anyone to read.",
    proof: { label: "Changelog", href: (nav) => nav.changelog },
  },
  {
    glyph: "status",
    title: "Show the numbers",
    text: "Availability is measured by probes and published, whether the month was good or not.",
    proof: { label: "Status page", href: () => statusUrl() },
  },
  {
    glyph: "sdk",
    title: "Keep the source open",
    text: "The server and dashboard are AGPL-3.0 and the client libraries are MIT, all on GitHub.",
    proof: { label: "Source on GitHub", href: () => GITHUB_URL },
  },
  {
    glyph: "docs",
    title: "Write things down",
    text: "How the platform works and what its limits are lives in the docs, not in someone's head.",
    proof: { label: "Documentation", href: () => docsUrl() },
  },
  {
    glyph: "about",
    title: "Say what the product does not do",
    text: "The home page states what a project does not include, next to what it does.",
    proof: { label: "What is not included", href: () => "/#included" },
  },
];

const HIRING_STEPS = [
  { title: "Application", text: "A person reads every application." },
  { title: "Conversation", text: "You talk with someone you would work with." },
  { title: "Work sample", text: "A small, real task. We tell you the expected time up front." },
  { title: "Decision", text: "We answer either way." },
];


/**
 * The /careers page, from the data the loaders returned. Each of the three may be null (its
 * endpoint did not answer): the block that needs it is left out or drops to one sentence.
 */
export function CareersView({
  postings,
  changelog,
  status,
  base,
}: {
  postings: PostingsReading | null;
  changelog: ChangelogReading | null;
  status: PublicStatus | null;
  base: string;
}) {
  const nav = siteNav();
  const roles = postings?.items ?? [];
  const accepting = postings?.accepting ?? false;
  const count = roles.length;

  return (
    <SiteShell closing={false} openRoles={count}>
      <JsonLd
        data={breadcrumbSchema([
          { name: "Home", url: `${base}/` },
          { name: "Careers", url: `${base}/careers` },
        ])}
      />

      <Section rule={false} spacing="default" className="pt-10 md:pt-14">
        <Container className={changelog ? "grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14" : undefined}>
          <div className="flex flex-col items-start gap-6">
            {count > 0 && accepting ? (
              <Badge tone="gold" shape="pill">
                Hiring
              </Badge>
            ) : null}
            <Heading level={1} size="site-h1" className="max-w-[16ch] text-balance md:max-w-[20ch]">
              Build the platform other builders rely on
            </Heading>
            <Lead>
              basefyio is an open-source backend platform: a SQL database for every project, with sign-in, storage and
              realtime on top. It is built by a small team at Talya Smart, in the open: the changelog, the status page
              and the source are public.
            </Lead>
            <div className="flex flex-wrap gap-3">
              {count > 0 ? (
                <>
                  <Button href="#roles" variant="primary" size="lg">
                    {`See open roles (${count})`}
                  </Button>
                  <Button href="#how-we-hire" variant="secondary" size="lg">
                    How we hire
                  </Button>
                </>
              ) : (
                <Button href="#how-we-hire" variant="primary" size="lg">
                  How we hire
                </Button>
              )}
            </div>
          </div>
          {changelog ? <HeroWindow changelog={changelog} changelogUrl={nav.changelog} /> : null}
        </Container>
      </Section>

      <Section rule={false} spacing="compact" aria-label="basefyio in numbers">
        <Container>
          <CareerFacts changelog={changelog} changelogUrl={nav.changelog} status={status} />
        </Container>
      </Section>

      <Section aria-labelledby="how-we-work">
        <Container className="flex flex-col gap-10">
          <SectionHeading
            id="how-we-work"
            title="How we work"
            lead="Five habits, each one something you can check from the outside."
            layout="split"
          />
          <ol className="border-t border-border">
            {PRINCIPLES.map((p, i) => (
              <li
                key={p.title}
                className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-b border-border py-5 md:grid-cols-[2rem_minmax(0,1fr)_minmax(0,1.4fr)_11rem] md:items-baseline md:gap-x-6"
              >
                <Glyph name={p.glyph} size={24} className="mt-0.5 text-brand-text md:self-start" />
                <h3 className="text-prose font-semibold text-foreground">
                  <span className="sr-only">{i + 1}. </span>
                  {p.title}
                </h3>
                <p className="col-start-2 text-body text-muted-foreground md:col-start-auto">{p.text}</p>
                <p className="col-start-2 text-body md:col-start-auto md:text-right">
                  <Link href={p.proof.href(nav)}>{p.proof.label}</Link>
                </p>
              </li>
            ))}
          </ol>
        </Container>
      </Section>

      <Section id="roles" aria-labelledby="open-roles" className="scroll-mt-14">
        <Container className="flex flex-col gap-10">
          <SectionHeading
            id="open-roles"
            title="Open roles"
            lead={
              postings === null
                ? undefined
                : count > 0
                  ? `${count} open ${count === 1 ? "role" : "roles"}, grouped by team.`
                  : undefined
            }
          />
          {postings === null ? (
            <p className="text-prose text-muted-foreground">Open roles could not be loaded right now. Please look again in a little while.</p>
          ) : (
            <>
              {count > 0 ? (
                <RoleList items={roles} />
              ) : (
                <p className="text-prose text-muted-foreground">No open roles are listed right now.</p>
              )}
              {!accepting ? (
                <p className="text-prose text-muted-foreground">We are not taking applications at the moment.</p>
              ) : (
                <OpenApplicationCard />
              )}
            </>
          )}
        </Container>
      </Section>

      <Section id="how-we-hire" aria-labelledby="how-we-hire-title" className="scroll-mt-14">
        <Container className="flex flex-col gap-10">
          <SectionHeading
            id="how-we-hire-title"
            title="How we hire"
            lead="Four steps. We say up front what each one asks of you."
            layout="split"
          />
          <ol className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
            {HIRING_STEPS.map((step, i) => (
              <li key={step.title} className="flex flex-col gap-2 border-t border-border-strong pt-4">
                <span className="text-body font-medium tabular-nums text-brand-text">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-title-sm font-semibold text-foreground">{step.title}</h3>
                <p className="text-body text-muted-foreground">{step.text}</p>
              </li>
            ))}
          </ol>
          <div className="flex flex-col gap-4 border-t border-border pt-8 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-body text-muted-foreground">
              What we keep about you, and for how long, is in the{" "}
              <Link href="/careers/privacy">applicant privacy notice</Link>.
            </p>
            <Button href="#roles" variant="primary" size="lg" className="shrink-0">
              {count > 0 ? `See open roles (${count})` : "See open roles"}
            </Button>
          </div>
        </Container>
      </Section>
    </SiteShell>
  );
}
