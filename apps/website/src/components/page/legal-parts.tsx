import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { getSiteLocale } from "@/lib/i18n/server";
import { Link } from "@/ui/link";

/** The tags a legal text uses; a page adds its own. */
export const legalTags = {
  strong: (words: ReactNode) => <strong>{words}</strong>,
  mail: (words: ReactNode) => <a href="mailto:support@talyasmart.com">{words}</a>,
  privacy: (words: ReactNode) => <Link href="/privacy">{words}</Link>,
  kvkk: (words: ReactNode) => <Link href="/kvkk">{words}</Link>,
};

/**
 * The line above a legal text in another language than English: the page is in English, or it is a translation and
 * the English text is the binding one. Nothing on an English page. `notice` false: the text says itself that it is English.
 */
export async function LegalLanguageNotice({ className, notice = true }: { className?: string; notice?: boolean }) {
  const { locale, contentLocale } = await getSiteLocale();
  if (contentLocale !== locale) return notice ? <EnglishOnlyNotice className={className} /> : null;
  if (locale === "en") return null;
  const t = await getTranslations("legal");
  return (
    <p data-legal-translation className={`border-l-2 border-border-strong pl-3 text-body-sm text-muted-foreground ${className ?? ""}`}>
      {t("binding")}
    </p>
  );
}
