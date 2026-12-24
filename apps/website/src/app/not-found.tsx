import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { NotFoundPage } from "@/components/not-found-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("errors.notFound");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

/**
 * Next.js renders this file into the payload of every page, as the content its error boundary would show: the
 * header, the text and the footer a second time (41 kB on each page). Only a page whose address has a parameter
 * calls notFound() (scripts/not-found.test.mjs), so the other pages get nothing here. The route of an unknown
 * address is "/_not-found". If Next.js stops naming the route, the page is drawn everywhere, as before.
 */
export default function NotFound() {
  const route = workAsyncStorage.getStore()?.route;
  return !route || route.includes("[") || route.startsWith("/_not-found") ? <NotFoundPage /> : null;
}
