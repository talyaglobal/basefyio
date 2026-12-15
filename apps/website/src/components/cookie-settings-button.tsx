"use client";

import { OPEN_SETTINGS_EVENT } from "@/lib/consent";
import { TextButton } from "@/ui/text-button";

export function CookieSettingsButton({ className }: { className?: string }) {
  return (
    <TextButton
      className={className}
      onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT))}
    >
      Cookie settings
    </TextButton>
  );
}
