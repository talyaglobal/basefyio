import { useTranslations } from "next-intl";
import { MarketingFeedbackClient } from "./marketing-feedback-client";

/** "Send feedback", in the footer and under the docs pages. */
export function MarketingFeedback({ appUrl, className }: { appUrl: string; className?: string }) {
  const t = useTranslations("shell.footer");
  return <MarketingFeedbackClient label={t("sendFeedback")} appUrl={appUrl} className={className} />;
}
