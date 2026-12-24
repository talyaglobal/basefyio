import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("cliConnect.meta");
  return withAbsoluteSiteUrls("/cli-connect", {
    title: t("title"),
    description: t("description"),
    robots: {
      index: false,
      follow: false,
    },
  });
}

export default function CliConnectLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
