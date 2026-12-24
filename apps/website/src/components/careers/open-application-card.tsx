import { useTranslations } from "next-intl";
import { Button } from "@/ui/button";
import { Glyph } from "@/ui/glyph";

/** "Don't see your role?": the card that leads to the general application. */
export function OpenApplicationCard({ className }: { className?: string }) {
  const t = useTranslations("careers.openApplication");
  const common = useTranslations("careers.common");
  return (
    <div
      className={`flex flex-col gap-4 rounded-lg border border-border bg-background p-6 shadow-soft-sm sm:flex-row sm:items-center sm:justify-between ${className ?? ""}`}
    >
      <div className="flex items-start gap-4">
        <Glyph name="careers" size={24} className="mt-0.5 shrink-0 text-brand-text" />
        <div className="flex flex-col gap-1">
          <h3 className="text-title-sm font-semibold text-foreground">{t("title")}</h3>
          <p className="text-body text-muted-foreground">
            {t("body")}
          </p>
        </div>
      </div>
      <Button href="/careers/open-application/apply" variant="secondary" size="lg" className="shrink-0">
        {common("sendOpen")}
      </Button>
    </div>
  );
}
