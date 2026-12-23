import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { frameText } from "@/lib/i18n/text-language";
import { CopyButtonClient } from "./copy-button-client";

export interface CopyButtonProps {
  /** The exact text that goes to the clipboard. */
  text: string;
  /** What is copied, for screen readers: "SQL" makes the button "Copy SQL". */
  subject?: string;
  /** An analytics event to send once the text was copied (the docs use it for code blocks). Nothing is sent without the visitor's analytics consent. */
  event?: { name: string; params?: Record<string, string> };
  className?: string;
}

/**
 * The only client part of CodeBlock. Shows "Copied" for two seconds; if the clipboard is not
 * available (an insecure origin, a denied permission) it shows "Copy failed". The outcome is
 * announced through a polite status region beside the button, so the button keeps its name
 * ("Copy SQL") and the reset to "Copy" is not read out.
 */
export function CopyButton({ subject, ...rest }: CopyButtonProps) {
  const t = useTranslations("ui.copy");
  // The subject is only for screen readers; its place in the sentence is the translation's.
  const values = {
    subject: subject ?? "",
    hidden: (words: ReactNode) => (subject ? <span className="sr-only">{words}</span> : null),
  };
  return (
    <CopyButtonClient
      {...rest}
      {...frameText(useLocale())}
      labels={{ idle: t.rich("copy", values), copied: t.rich("copied", values), failed: t.rich("failed", values) }}
      status={{ copied: t("copiedStatus"), failed: t("failedStatus") }}
    />
  );
}
