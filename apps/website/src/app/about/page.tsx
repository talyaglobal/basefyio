import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import {
  Block,
  Measure,
  PageHeader,
  TableSurface,
} from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { aboutPageSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { docsUrl } from "@/lib/public-hosts";
import { PLAN_DATA } from "@/lib/content/plan-facts";
import { aboutPlanArgs } from "@/lib/about-plan-args";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { ABOUT_UPDATED } from "@/lib/seo/dates";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, Td, Th, Tr } from "@/ui/table";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("about.meta");
  return buildMetadata({ path: "/about", title: t("title"), description: t("description") });
}

export default async function AboutPage() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/about`;
  const t = await getTranslations("about");
  const plans = aboutPlanArgs(PLAN_DATA, await getLocale());

  const facts = [
    ["name", t("facts.values.name")],
    ["madeBy", "Talya Smart"],
    ["licenses", t("facts.values.licenses")],
    ["hosting", t("facts.values.hosting")],
    ["freePlan", t("facts.values.freePlan", plans.free)],
    ["paidPlans", t("facts.values.paidPlans", plans.paid)],
    ["status", t("facts.values.status")],
  ] as const;

  return (
    <SiteShell>
      <JsonLd data={aboutPageSchema(url, base, t("meta.title"))} />
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: t("page.breadcrumbHome"), url: `${base}/` },
            { name: t("page.breadcrumbAbout"), url },
          ]}
        />
        <PageHeader title={t("meta.title")} lead={t("page.lead")}>
          <p className="mt-4 max-w-[42rem] text-prose text-muted-foreground">{t("page.domain", { other: "basefy.io" })}</p>
        </PageHeader>

        <Block title={t("facts.title")} first>
          <TableSurface>
            <Table
              caption={t("facts.caption")}
              density="default"
              source={{ label: t("facts.source"), href: "/pricing" }}
              sourceDate={ABOUT_UPDATED}
            >
              <TBody>
                {facts.map(([key, value]) => (
                  <Tr key={key}>
                    <Th scope="row" className="w-[28%]">
                      {t(`facts.labels.${key}`)}
                    </Th>
                    <Td>{value}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableSurface>
        </Block>

        <Block title={t("what.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>{t("what.body")}</p>
            </Prose>
          </Measure>
        </Block>

        <Block title={t("audience.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                {t.rich("audience.body", {
                  useCases: (words) => <Link href="/use-cases">{words}</Link>,
                  guide: (words) => <Link href="/guides/best-backend-database-for-startups">{words}</Link>,
                  compare: (words) => <Link href="/compare">{words}</Link>,
                })}
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title={t("builder.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                {t.rich("builder.body", {
                  github: (words) => (
                    <Link href="https://github.com/talyaglobal/basefyio" newTab>
                      {words}
                    </Link>
                  ),
                })}
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title={t("contact.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                {t.rich("contact.body", {
                  email: CONTACT_EMAIL,
                  mail: (words) => <Link href={`mailto:${CONTACT_EMAIL}`}>{words}</Link>,
                  docs: (words) => <Link href={docsUrl()}>{words}</Link>,
                  status: (words) => <Link href="/status">{words}</Link>,
                  privacy: (words) => <Link href="/privacy">{words}</Link>,
                  terms: (words) => <Link href="/terms">{words}</Link>,
                })}
              </p>
            </Prose>
          </Measure>
        </Block>
      </Container>
    </SiteShell>
  );
}
