"use client";

import { LocaleLink } from "@/ui/locale-link";
import { usePrivacyRegion } from "@/components/use-privacy-region";

export type RegionalPrivacyText = Record<"eu" | "us" | "other", string>;

export function RegionalPrivacyLinkClient({ text, className }: { text: RegionalPrivacyText; className?: string }) {
  const region = usePrivacyRegion();
  const link = {
    tr: { href: "/kvkk", label: "KVKK" }, // the Turkish law's own name
    eu: { href: "/privacy#gdpr", label: text.eu },
    us: { href: "/privacy#us", label: text.us },
    other: { href: "/privacy#regional", label: text.other },
  }[region ?? "other"];
  return (
    <LocaleLink href={link.href} className={className}>
      {link.label}
    </LocaleLink>
  );
}
