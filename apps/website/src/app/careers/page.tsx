import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CareersView } from "@/components/careers/careers-view";
import { getChangelog, getOpenPostings, getStatusSummary } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getSiteUrlFromRequest } from "@/lib/site-url";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("careers.meta");
  return buildMetadata({ path: "/careers", title: t("title"), description: t("description") });
}

export default async function CareersPage() {
  const [postings, changelog, status, siteUrl] = await Promise.all([
    getOpenPostings(),
    getChangelog(),
    getStatusSummary(),
    getSiteUrlFromRequest(),
  ]);
  return <CareersView postings={postings} changelog={changelog} status={status} base={siteUrl.replace(/\/$/, "")} />;
}
