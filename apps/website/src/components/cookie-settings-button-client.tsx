"use client";

import { OPEN_SETTINGS_EVENT } from "@/lib/consent";
import { TextButton } from "@/ui/text-button";

export function CookieSettingsButtonClient({ label, className }: { label: string; className?: string }) {
  return (
    <TextButton
      className={className}
      onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT))}
    >
      {label}
    </TextButton>
  );
}
