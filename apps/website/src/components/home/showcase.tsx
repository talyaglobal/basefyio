import { useLocale, useTranslations } from "next-intl";
import { formatDay } from "@/lib/i18n/dates";
import { getShot } from "@/lib/shots";
import { getAppPortalUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { Tabs } from "@/ui/tabs";
import { Window } from "@/ui/window";
import { ProductShot } from "./product-shot";

/** The captures, by the name of their file; the words are home.showcase.views.<id>. */
const VIEWS = ["tables", "sql", "overview"] as const;

/**
 * Block 4, the product band (navy): the dashboard as it is, three screenshots behind pill tabs,
 * each in a window. They are captured from the live dashboard with scripts/evidence/shots.mjs;
 * the source line names the version and the date.
 */
export function Showcase() {
  const t = useTranslations("home.showcase");
  const locale = useLocale();
  return (
    <Section tone="navy" spacing="spacious" id="dashboard" aria-labelledby="dashboard-title" data-home-section="showcase">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading
          id="dashboard-title"
          layout="split"
          title={t("title")}
          lead={t.rich("lead", {
            link: (words) => (
              <a href={getAppPortalUrl()} className="text-link underline decoration-1 underline-offset-[3px] hover:decoration-2">
                {words}
              </a>
            ),
          })}
        />
        <Tabs
          label={t("tabsLabel")}
          variant="pill"
          tone="stage"
          panelClassName="pt-6 md:pt-8"
          items={VIEWS.map((id) => ({
            id,
            label: t(`views.${id}.label`),
            content: (
              <figure className="flex flex-col gap-3">
                <Window bare>
                  <ProductShot name={id} alt={t(`views.${id}.alt`)} />
                </Window>
                <figcaption className="text-body-sm text-muted-foreground">
                  {t("captured", { version: getShot(id, locale).version, date: formatDay(getShot(id, locale).capturedOn, locale) })} {t("caption")}
                </figcaption>
              </figure>
            ),
          }))}
        />
      </Container>
    </Section>
  );
}
