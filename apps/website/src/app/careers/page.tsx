import type { Metadata } from "next";
import { CareersView } from "@/components/careers/careers-view";
import { getChangelog, getOpenPostings, getStatusSummary } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getSiteUrlFromRequest } from "@/lib/site-url";

const TITLE = "Careers";
const DESCRIPTION =
  "Open roles at basefyio, an open-source backend platform built in the open by a small team at Talya Smart, and how hiring works here.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/careers", title: TITLE, description: DESCRIPTION });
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
