import { useLocale, useTranslations } from "next-intl";
import { ProductShot } from "@/components/home/product-shot";
import { formatDay } from "@/lib/i18n/dates";
import { docShotFor } from "@/lib/docs/shots";
import { getShot } from "@/lib/shots";
import { Window } from "@/ui/window";

/**
 * The dashboard page a documentation page is about, captured in the reader's language. It comes from
 * the template and not from the MDX, so the translated texts and the Markdown twins stay as they are.
 */
export function DocShot({ slug, className }: { slug: string; className?: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const doc = docShotFor(slug);
  if (!doc) return null;
  const { version, capturedOn } = getShot(doc.shot, locale);
  return (
    <figure className={className}>
      <Window bare flat>
        <ProductShot name={doc.shot} alt={t(doc.alt)} />
      </Window>
      <figcaption className="mt-2 text-body-sm text-muted-foreground">
        {t("home.showcase.captured", { version, date: formatDay(capturedOn, locale) })}
      </figcaption>
    </figure>
  );
}
