import { SiteShell } from "@/components/site-shell";
import type { Metadata } from "next";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { docsUrl } from "@/lib/public-hosts";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("errors.notFound");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

export default function NotFound() {
  const t = useTranslations("errors.notFound");
  return (
    <SiteShell>
      <Container className="py-20 md:py-32">
        <p className="mb-4 text-body-sm font-medium text-brand-text">{t("eyebrow")}</p>
        <Heading level={1} size="site-h1" className="max-w-[40rem] text-balance">
          {t("title")}
        </Heading>
        <Lead className="mt-5 max-w-[36rem]">{t("body")}</Lead>
        <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Button href="/" variant="primary" size="lg">
            {t("home")}
          </Button>
          <Link href={docsUrl()} className="text-prose">
            {t("docs")}
          </Link>
          <Link href="/pricing" className="text-prose">
            {t("pricing")}
          </Link>
        </div>
      </Container>
    </SiteShell>
  );
}
