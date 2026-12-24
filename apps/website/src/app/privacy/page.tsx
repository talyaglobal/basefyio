import type { Metadata } from "next";
import { getHeadTranslations } from "@/i18n/head-translations";
import type { ReactNode } from "react";
import { SiteShell } from "@/components/site-shell";
import { CookieSettingsButton } from "@/components/cookie-settings-button";
import { PageHeader, Measure } from "@/components/page/parts";
import { RegionalPrivacy } from "@/components/regional-privacy";
import { buildMetadata } from "@/lib/seo/metadata";
import { formatDate } from "@/lib/i18n/dates";
import { bodyLanguage, getSiteLocale } from "@/lib/i18n/server";
import { LegalLanguageNotice, legalTags } from "@/components/page/legal-parts";
import { Container } from "@/ui/container";
import { Link, linkClass } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { CompanyBlock } from "@/components/page/company-block";

const UPDATED = "2026-12-24";

const rich = {
  ...legalTags,
  subprocessors: (words: ReactNode) => <Link href="/subprocessors">{words}</Link>,
  cookieSettings: () => <CookieSettingsButton className={linkClass} />,
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("legal.privacy.meta");
  return buildMetadata({ path: "/privacy", title: t("title"), description: t("description") });
}

export default async function PrivacyPage() {
  // The language of the text, translated as a whole or not at all: never half a legal text in each language.
  const [body, { contentLocale }, legal, t] = await Promise.all([bodyLanguage("/privacy"), getSiteLocale(), getHeadTranslations("legal"), getHeadTranslations("legal.privacy")]);
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <LegalLanguageNotice className="mb-6" />
        <PageHeader title={t("meta.title")} meta={legal("updated", { date: formatDate(UPDATED, contentLocale) })} />

        <Measure>
        <Prose>
          <p>{t.rich("intro.text", rich)}</p>
          <CompanyBlock />

          <h2>{t("collect.title")}</h2>
          <ul>
            <li>{t.rich("collect.item1", rich)}</li>
            <li>{t.rich("collect.item2", rich)}</li>
            <li>{t.rich("collect.item3", rich)}</li>
            <li>{t.rich("collect.item4", rich)}</li>
          </ul>

          <h2>{t("use.title")}</h2>
          <ul>
            <li>{t("use.item1")}</li>
            <li>{t("use.item2")}</li>
            <li>{t("use.item3")}</li>
            <li>{t("use.item4")}</li>
            <li>{t("use.item5")}</li>
          </ul>

          <h2>{t("bases.title")}</h2>
          <p>{t("bases.text")}</p>

          <h2>{t("processors.title")}</h2>
          <p>{t("processors.text")}</p>
          <ul>
            <li>{t.rich("processors.item1", rich)}</li>
            <li>{t.rich("processors.item2", rich)}</li>
            <li>{t.rich("processors.item3", rich)}</li>
            <li>{t.rich("processors.item4", rich)}</li>
            <li>{t.rich("processors.item5", rich)}</li>
            <li>{t.rich("processors.item6", rich)}</li>
            <li>{t.rich("processors.item7", rich)}</li>
            <li>{t.rich("processors.item8", rich)}</li>
            <li>{t.rich("processors.item9", rich)}</li>
          </ul>
          <p>{t.rich("processors.text2", rich)}</p>

          <h2>{t("analytics.title")}</h2>
          <p>{t.rich("analytics.text", rich)}</p>

          <h2>{t("storage.title")}</h2>
          <p>{t("storage.text")}</p>
          <p>{t("storage.text2")}</p>
          <Table caption={t("storage.caption")} density="prose">
            <THead>
              <Tr>
                <Th>{t("storage.columns.name")}</Th>
                <Th>{t("storage.columns.kind")}</Th>
                <Th>{t("storage.columns.purpose")}</Th>
                <Th>{t("storage.columns.consent")}</Th>
              </Tr>
            </THead>
            <TBody>
              <Tr>
                <Th scope="row"><code>bf_analytics_consent</code></Th>
                <Td>{t("storage.rows.analyticsConsent.kind")}</Td>
                <Td>{t("storage.rows.analyticsConsent.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>theme</code></Th>
                <Td>{t("storage.rows.theme.kind")}</Td>
                <Td>{t("storage.rows.theme.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_locale</code></Th>
                <Td>{t("storage.rows.locale.kind")}</Td>
                <Td>{t("storage.rows.locale.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_site_locale</code></Th>
                <Td>{t("storage.rows.siteLocale.kind")}</Td>
                <Td>{t("storage.rows.siteLocale.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_locale_base</code></Th>
                <Td>{t("storage.rows.localeBase.kind")}</Td>
                <Td>{t("storage.rows.localeBase.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_locale_pending</code></Th>
                <Td>{t("storage.rows.localePending.kind")}</Td>
                <Td>{t("storage.rows.localePending.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_tz_locale</code></Th>
                <Td>{t("storage.rows.tzLocale.kind")}</Td>
                <Td>{t("storage.rows.tzLocale.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf-tabs:*</code></Th>
                <Td>{t("storage.rows.tabs.kind")}</Td>
                <Td>{t("storage.rows.tabs.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio-careers-draft:*</code></Th>
                <Td>{t("storage.rows.careersDraft.kind")}</Td>
                <Td>{t("storage.rows.careersDraft.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_access_token</code></Th>
                <Td>{t("storage.rows.accessToken.kind")}</Td>
                <Td>{t("storage.rows.accessToken.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_rt</code></Th>
                <Td>{t("storage.rows.refreshToken.kind")}</Td>
                <Td>{t("storage.rows.refreshToken.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_rt_set</code>, <code>basefyio_logged_in</code>, <code>basefyio_root</code></Th>
                <Td>{t("storage.rows.sessionMarkers.kind")}</Td>
                <Td>{t("storage.rows.sessionMarkers.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_mobile_login</code></Th>
                <Td>{t("storage.rows.mobileLogin.kind")}</Td>
                <Td>{t("storage.rows.mobileLogin.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row">{t("storage.rows.turnstile.name")}</Th>
                <Td>{t("storage.rows.turnstile.kind")}</Td>
                <Td>{t("storage.rows.turnstile.purpose")}</Td>
                <Td>{t("storage.no")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>_ga</code>, <code>_ga_*</code></Th>
                <Td>{t("storage.rows.googleAnalytics.kind")}</Td>
                <Td>{t("storage.rows.googleAnalytics.purpose")}</Td>
                <Td>{t("storage.yesOutsideUs")}</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>datafast_*</code></Th>
                <Td>{t("storage.rows.datafast.kind")}</Td>
                <Td>{t("storage.rows.datafast.purpose")}</Td>
                <Td>{t("storage.yesOutsideUs")}</Td>
              </Tr>
            </TBody>
          </Table>

          <h2>{t("retention.title")}</h2>
          <p>{t("retention.text")}</p>

          <h2>{t("security.title")}</h2>
          <p>{t("security.text")}</p>

          <h2>{t("rights.title")}</h2>
          <p>{t("rights.text")}</p>

          <h2>{t("transfers.title")}</h2>
          <p>{t("transfers.text")}</p>

          <h2>{t("children.title")}</h2>
          <p>{t("children.text")}</p>

          <h2>{t("changes.title")}</h2>
          <p>{t("changes.text")}</p>

          <h2>{t("contact.title")}</h2>
          <p>{t.rich("contact.text", rich)}</p>

          <h2>{t("marketing.title")}</h2>
          <p>{t.rich("marketing.text", rich)}</p>

          <RegionalPrivacy
            title={t("regional.title")}
            text={t("regional.text")}
            notices={[
              {
                id: "gdpr",
                region: "eu",
                title: t("regional.gdpr.title"),
                body: (
                  <>
                    <p>{t("regional.gdpr.text")}</p>
                    <p>{t("regional.gdpr.text2")}</p>
                    <p>{t.rich("regional.gdpr.text3", rich)}</p>
                  </>
                ),
              },
              {
                id: "us",
                region: "us",
                title: t("regional.us.title"),
                body: (
                  <>
                    <p>{t("regional.us.text")}</p>
                    <p>{t("regional.us.text2")}</p>
                    <p>{t.rich("regional.us.text3", rich)}</p>
                  </>
                ),
              },
              { id: "turkiye", region: "tr", title: t("regional.turkiye.title"), body: <p>{t.rich("regional.turkiye.text", rich)}</p> },
            ]}
          />

          <p className="text-body-sm text-muted-foreground">{t("marketing.text2")}</p>
        </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
