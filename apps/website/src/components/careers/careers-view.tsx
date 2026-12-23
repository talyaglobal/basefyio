import { useTranslations } from "next-intl";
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

type Nav = ReturnType<typeof siteNav>;

/** The habits, in order; their words are `careers.principles.items`. */
const PRINCIPLES = [
  { key: "ship", glyph: "changelog", href: (nav: Nav) => nav.changelog },
  { key: "numbers", glyph: "status", href: () => statusUrl() },
  { key: "source", glyph: "sdk", href: () => GITHUB_URL },
  { key: "write", glyph: "docs", href: () => docsUrl() },
  { key: "limits", glyph: "about", href: () => "/#included" },
] as const satisfies ReadonlyArray<{ key: string; glyph: GlyphName; href: (nav: Nav) => string }>;

const HIRING_STEPS = ["application", "conversation", "sample", "decision"] as const;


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
  const t = useTranslations("careers");
  const nav = siteNav();
  const roles = postings?.items ?? [];
  const accepting = postings?.accepting ?? false;
  const count = roles.length;

  return (
    <SiteShell closing={false} openRoles={count}>
      <JsonLd
        data={breadcrumbSchema([
          { name: t("common.breadcrumbHome"), url: `${base}/` },
          { name: t("meta.title"), url: `${base}/careers` },
        ])}
      />

      <Section rule={false} spacing="default" className="pt-10 md:pt-14">
        <Container className={changelog ? "grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14" : undefined}>
          <div className="flex flex-col items-start gap-6">
            {count > 0 && accepting ? (
              <Badge tone="gold" shape="pill">
                {t("hero.badge")}
              </Badge>
            ) : null}
            <Heading level={1} size="site-h1" className="max-w-[16ch] text-balance md:max-w-[20ch]">
              {t("hero.title")}
            </Heading>
            <Lead>
              {t("hero.lead")}
            </Lead>
            <div className="flex flex-wrap gap-3">
              {count > 0 ? (
                <>
                  <Button href="#roles" variant="primary" size="lg">
                    {t("roles.seeCount", { count })}
                  </Button>
                  <Button href="#how-we-hire" variant="secondary" size="lg">
                    {t("common.howWeHire")}
                  </Button>
                </>
              ) : (
                <Button href="#how-we-hire" variant="primary" size="lg">
                  {t("common.howWeHire")}
                </Button>
              )}
            </div>
          </div>
          {changelog ? <HeroWindow changelog={changelog} changelogUrl={nav.changelog} /> : null}
        </Container>
      </Section>

      <Section rule={false} spacing="compact" aria-label={t("hero.factsLabel")}>
        <Container>
          <CareerFacts changelog={changelog} changelogUrl={nav.changelog} />
        </Container>
      </Section>

      <Section aria-labelledby="how-we-work">
        <Container className="flex flex-col gap-10">
          <SectionHeading
            id="how-we-work"
            title={t("principles.title")}
            lead={t("principles.lead")}
            layout="split"
          />
          <ol className="border-t border-border">
            {PRINCIPLES.map((p, i) => (
              <li
                key={p.key}
                className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-b border-border py-5 md:grid-cols-[2rem_minmax(0,1fr)_minmax(0,1.4fr)_11rem] md:items-baseline md:gap-x-6"
              >
                <Glyph name={p.glyph} size={24} className="mt-0.5 text-brand-text md:self-start" />
                <h3 className="text-prose font-semibold text-foreground">
                  <span className="sr-only">{i + 1}. </span>
                  {t(`principles.items.${p.key}.title`)}
                </h3>
                <p className="col-start-2 text-body text-muted-foreground md:col-start-auto">{t(`principles.items.${p.key}.text`)}</p>
                <p className="col-start-2 text-body md:col-start-auto md:text-right">
                  <Link href={p.href(nav)}>{p.key === "ship" ? t("common.changelog") : t(`principles.items.${p.key}.proof`)}</Link>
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
            title={t("roles.title")}
            lead={
              postings === null
                ? undefined
                : count > 0
                  ? t("roles.lead", { count })
                  : undefined
            }
          />
          {postings === null ? (
            <p className="text-prose text-muted-foreground">{t("roles.unavailable")}</p>
          ) : (
            <>
              {count > 0 ? (
                <RoleList items={roles} />
              ) : (
                <p className="text-prose text-muted-foreground">{t("roles.none")}</p>
              )}
              {!accepting ? (
                <p className="text-prose text-muted-foreground">{t("common.notTaking")}</p>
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
            title={t("common.howWeHire")}
            lead={t("hiring.lead")}
            layout="split"
          />
          <ol className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
            {HIRING_STEPS.map((step, i) => (
              <li key={step} className="flex flex-col gap-2 border-t border-border-strong pt-4">
                <span className="text-body font-medium tabular-nums text-brand-text">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-title-sm font-semibold text-foreground">{t(`hiring.steps.${step}.title`)}</h3>
                <p className="text-body text-muted-foreground">{t(`hiring.steps.${step}.text`)}</p>
              </li>
            ))}
          </ol>
          <div className="flex flex-col gap-4 border-t border-border pt-8 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-body text-muted-foreground">
              {t.rich("hiring.privacy", { link: (words) => <Link href="/careers/privacy">{words}</Link> })}
            </p>
            <Button href="#roles" variant="primary" size="lg" className="shrink-0">
              {count > 0 ? t("roles.seeCount", { count }) : t("roles.see")}
            </Button>
          </div>
        </Container>
      </Section>
    </SiteShell>
  );
}
