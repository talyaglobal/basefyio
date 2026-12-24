import { useLocale, useTranslations } from "next-intl";
import { frameText } from "@/lib/i18n/text-language";
import { CookieSettingsButtonClient } from "./cookie-settings-button-client";

/** Opens the cookie banner again: the footer, the privacy policy and the KVKK notice. */
export function CookieSettingsButton({ className }: { className?: string }) {
  const t = useTranslations("shell.footer");
  // Also inside the English privacy policy, where the label stays in the reader's language.
  return <CookieSettingsButtonClient label={t("cookieSettings")} language={frameText(useLocale())} className={className} />;
}
