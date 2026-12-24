import type { Translator } from "@/i18n/translator";
import type { BadgeTone } from "@/ui/badge";

export type ChangeKind = "feature" | "bugfix" | "improvement" | "breaking";

export function kindLabels(t: Translator<"content.changelog.kind">): Record<ChangeKind, string> {
  return { feature: t("feature"), bugfix: t("bugfix"), improvement: t("improvement"), breaking: t("breaking") };
}

export const KIND_TONE: Record<ChangeKind, BadgeTone> = {
  feature: "success",
  bugfix: "warning",
  improvement: "neutral",
  breaking: "danger",
};
