import { useLocale, useTranslations } from "next-intl";
import { frameText } from "@/lib/i18n/text-language";
import { TabsClient, type TabsProps } from "./tabs-client";

export type { TabItem, TabsProps, TabsVariant } from "./tabs-client";

/**
 * WAI-ARIA tabs with automatic activation: Left and Right move and select (wrapping), Home and
 * End jump to the ends, Tab moves into the panel. All panels are server-rendered; the inactive
 * ones are hidden.
 */
export function Tabs(props: TabsProps) {
  const t = useTranslations("ui.tabs");
  // The words belong to the arrows; without them nothing goes to the browser.
  return (
    <TabsClient {...props} arrowLabels={props.arrows ? { previous: t("previous"), next: t("next") } : undefined} listLanguage={frameText(useLocale())} />
  );
}
