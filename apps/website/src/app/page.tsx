import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { Agents } from "@/components/home/agents";
import { Capabilities } from "@/components/home/capabilities";
import { Hero } from "@/components/home/hero";
import { Hosting } from "@/components/home/hosting";
import { MoveIn } from "@/components/home/move-in";
import { HomePricing } from "@/components/home/pricing";
import { getLaunchReading } from "@/lib/launch-pricing";
import { Shipped } from "@/components/home/shipped";
import { Showcase } from "@/components/home/showcase";
import { heroShotsReady } from "@/lib/shots";
import { Testimonials } from "@/components/home/testimonials";
import { WorksWith } from "@/components/home/works-with";
import { HomeFaq } from "@/components/home-faq";
import { SiteShell } from "@/components/site-shell";
import { siteNav } from "@/components/site/nav";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import {
  getChangelog,
  getPublicPlans,
  getRegistryVersion,
  getStatusSummary,
  latestRelease,
} from "@/lib/platform-data";
import { getAppSignupUrl } from "@/lib/site-url";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("home.meta");
  const ogTitle = t("ogTitle");
  const pageDescription = t("description");
  return withAbsoluteSiteUrls("/", {
    description: pageDescription,
    twitter: { title: ogTitle, description: pageDescription },
    openGraph: {
      title: ogTitle,
      description: pageDescription,
    },
  });
}

/**
 * The home page (marketing v3, plan 5): the hero stage, the capabilities bento, coding
 * agents, the integration guides, moving in, the dashboard band, hosted or self-hosted, pricing, recent releases and the questions.
 * The closing band and the footer come from the site shell. Every figure is read at request time
 * from a public endpoint (plans, changelog, status, npm); a block whose endpoint does not answer
 * drops to one sentence. No API response is shown until the evidence pipeline has recorded one
 * (scripts/evidence): output is never typed in.
 *
 * Most visits get this page from memory (lib/home-cache.ts): it may depend on nothing of the request but
 * what HomeVariant there names.
 */
export default async function Home() {
  const [plans, changelog, status, jsVersion, cliVersion, launch] = await Promise.all([
    getPublicPlans(),
    getChangelog(await getLocale()),
    getStatusSummary(),
    getRegistryVersion("basefyio-js"),
    getRegistryVersion("basefyio-cli"),
    getLaunchReading(),
  ]);
  const nav = siteNav();
  const freePlan = plans?.plans.find((p) => p.name === "free" && p.priceMonthly === 0) ?? null;
  const signupUrl = getAppSignupUrl();
  const complete = plans && changelog && status && jsVersion && cliVersion && launch.live;

  return (
    <SiteShell>
      {/* PARTIAL_MARK of lib/home-cache.ts: a page with a block missing is kept for seconds only. */}
      {complete ? null : <span hidden data-home-data="partial" />}
      <Hero
        release={latestRelease(changelog)}
        changelogUrl={nav.changelog}
        freePlan={freePlan}
        status={status}
        signupUrl={signupUrl}
      />
      <Capabilities />
      <Agents />
      <WorksWith />
      <MoveIn />
      <Testimonials />
      {heroShotsReady() ? null : <Showcase />}
      <Hosting status={status} npm={{ js: jsVersion, cli: cliVersion }} />
      <HomePricing reading={plans} launch={launch.view} />
      <Shipped changelog={changelog} changelogUrl={nav.changelog} />
      <HomeFaq />
    </SiteShell>
  );
}
