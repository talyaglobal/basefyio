import { useTranslations } from "next-intl";
import { CookieSettingsButtonClient } from "./cookie-settings-button-client";

/** Opens the cookie banner again: the footer, the privacy policy and the KVKK notice. */
export function CookieSettingsButton({ className }: { className?: string }) {
  const t = useTranslations("shell.footer");
  return <CookieSettingsButtonClient label={t("cookieSettings")} className={className} />;
}
