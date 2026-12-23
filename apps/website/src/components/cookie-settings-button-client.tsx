"use client";

import { OPEN_SETTINGS_EVENT } from "@/lib/consent";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { TextButton } from "@/ui/text-button";

export function CookieSettingsButtonClient({ label, language, className }: { label: string; language?: TextLanguage; className?: string }) {
  return (
    <TextButton
      {...language}
      className={className}
      onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT))}
    >
      {label}
    </TextButton>
  );
}
