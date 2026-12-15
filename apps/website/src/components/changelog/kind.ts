import type { BadgeTone } from "@/ui/badge";

export type ChangeKind = "feature" | "bugfix" | "improvement" | "breaking";

export const KIND_LABEL: Record<ChangeKind, string> = {
  feature: "New feature",
  bugfix: "Bug fix",
  improvement: "Improvement",
  breaking: "Breaking change",
};

export const KIND_TONE: Record<ChangeKind, BadgeTone> = {
  feature: "success",
  bugfix: "warning",
  improvement: "neutral",
  breaking: "danger",
};
