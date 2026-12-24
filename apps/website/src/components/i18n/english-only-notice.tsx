import { getTranslations } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { frameText } from "@/lib/i18n/text-language";
import { cx } from "@/ui/cx";

/**
 * One line above a body that is shown in English because it has no translation, in the reader's
 * language. Nothing on an English page and nothing once the body is translated. `always`: the caller has seen that
 * the text it got is English, whatever the list of translations says.
 */
export async function EnglishOnlyNotice({ className, always = false }: { className?: string; always?: boolean }) {
  const { locale, contentLocale } = await getSiteLocale();
  if (locale === "en" || (contentLocale === locale && !always)) return null;
  const t = await getTranslations("content");
  return (
    <p data-english-only className={cx("border-l-2 border-border-strong pl-3 text-body-sm text-muted-foreground", className)} {...frameText(locale)}>
      {t("englishOnly")}
    </p>
  );
}
