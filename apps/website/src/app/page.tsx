import type { Metadata } from "next";
import { Capabilities } from "@/components/home/capabilities";
import { Hero } from "@/components/home/hero";
import { Operations } from "@/components/home/operations";
import { HomePricing } from "@/components/home/pricing";
import { Showcase } from "@/components/home/showcase";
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

const ogTitle = "basefyio — The Open Source Database Platform";
const pageDescription =
  "Backend-as-a-service for developers: its own SQL database, auth, storage, auto REST API, JS SDK and CLI for every project.";

export async function generateMetadata(): Promise<Metadata> {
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
 * The home page: the blocks of plan 1.3 and the questions, on alternating bands (plain, navy
 * product band, tinted pricing, plain). Every figure is read at request time
 * from a public endpoint (plans, changelog, status, npm); a block whose endpoint does not answer
 * drops to one sentence. The "three requests, with what came back" block is left out until the
 * evidence pipeline has recorded those responses (scripts/evidence): output is never typed in.
 */
export default async function Home() {
  const [plans, changelog, status, jsVersion, cliVersion] = await Promise.all([
    getPublicPlans(),
    getChangelog(),
    getStatusSummary(),
    getRegistryVersion("basefyio-js"),
    getRegistryVersion("basefyio-cli"),
  ]);
  const nav = siteNav();
  const freePlan = plans?.plans.find((p) => p.name === "free" && p.priceMonthly === 0) ?? null;

  return (
    <SiteShell>
      <Hero
        release={latestRelease(changelog)}
        changelogUrl={nav.changelog}
        freePlan={freePlan}
        signupUrl={getAppSignupUrl()}
      />
      <Capabilities />
      <Showcase />
      <HomePricing reading={plans} />
      <Operations status={status} changelog={changelog} changelogUrl={nav.changelog} npm={{ js: jsVersion, cli: cliVersion }} />
      <HomeFaq />
    </SiteShell>
  );
}
