import { useTranslations } from "next-intl";
import { RegionalPrivacyLinkClient } from "./regional-privacy-link-client";

/** The footer's link to the privacy text of the visitor's region, which only the browser knows. */
export function RegionalPrivacyLink({ className, leavesHost }: { className?: string; leavesHost?: boolean }) {
  const t = useTranslations("shell.footer.regionalPrivacy");
  return <RegionalPrivacyLinkClient text={{ eu: t("eu"), us: t("us"), other: t("other") }} className={className} leavesHost={leavesHost} />;
}
