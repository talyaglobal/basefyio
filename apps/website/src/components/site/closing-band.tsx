import { getLocale, getTranslations } from "next-intl/server";
import { docsUrl } from "@/lib/public-hosts";
import { formatPlanBytes, formatPlanPrice, getPublicPlans } from "@/lib/platform-data";
import { Button } from "@/ui/button";
import { CommandPill } from "@/ui/command-pill";
import { cx } from "@/ui/cx";
import { Stage } from "@/ui/stage";
import { siteNav } from "./nav";
import { isSignedIn } from "./shell-data";

export interface ClosingBandProps {
  /** False on the docs and status hosts, where links to the main site must be absolute. */
  onApex?: boolean;
  className?: string;
}

/** The install command shown on the stage (packages/sdk/README.md). */
const INSTALL_COMMAND = "npm install basefyio-js";

/**
 * The closing call to action of every SiteShell page, right above the footer: the page's one
 * stage, with "Start with one project", the live Free plan line (one plain sentence when the plans
 * endpoint does not answer), Start a project (or Dashboard when signed in), Read the docs and
 * the install command. SiteShell renders it unless a page passes `closing={false}`.
 */
export async function ClosingBand({ onApex = true, className }: ClosingBandProps) {
  const nav = siteNav(onApex);
  const [t, navT, pricing, plans, signedIn, locale] = await Promise.all([
    getTranslations("shell.closing"),
    getTranslations("shell.nav"),
    getTranslations("pricing"),
    getPublicPlans(),
    isSignedIn(),
    getLocale(),
  ]);
  const freePlan = plans?.plans.find((p) => p.name === "free" && p.priceMonthly === 0) ?? null;
  const primary = signedIn ? nav.dashboard : nav.start;

  return (
    <section aria-labelledby="closing-band-title" className={cx("mx-auto w-full max-w-6xl px-6 pb-16 pt-8 md:pb-24 md:pt-12", className)}>
      <Stage>
        <div className="grid grid-cols-1 gap-10 px-6 py-12 sm:px-10 md:py-16 lg:grid-cols-12 lg:items-end lg:gap-8 lg:px-14 lg:py-20">
          <div className="flex flex-col gap-4 lg:col-span-7">
            <h2
              id="closing-band-title"
              className="text-balance font-display text-display-sm font-semibold text-stage-foreground md:text-site-h1"
            >
              {t("title")}
            </h2>
            <p className="max-w-[34rem] text-lead text-stage-muted">
              {freePlan?.maxProjects
                ? t("freePlan", {
                    price: formatPlanPrice(freePlan.priceMonthly, locale),
                    projects: freePlan.maxProjects,
                    database: formatPlanBytes(freePlan.maxDbSizeBytes, pricing, locale),
                  })
                : t("freePlanUnknown")}
            </p>
          </div>
          <div className="flex flex-col gap-5 lg:col-span-5 lg:items-end">
            <div className="flex flex-wrap gap-3">
              <Button href={primary.href} variant="inverse" size="xl">
                {navT(`items.${primary.key}.label`)}
              </Button>
              <Button href={docsUrl()} variant="inverse-ghost" size="xl">
                {t("docs")}
              </Button>
            </div>
            {/* Below 390px the command is wider than the pill at the code size. */}
            <CommandPill command={INSTALL_COMMAND} tone="stage" className="max-[389px]:[&_code]:text-body-sm" />
          </div>
        </div>
      </Stage>
    </section>
  );
}
