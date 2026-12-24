"use client";

import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { usePrivacyRegion } from "@/components/use-privacy-region";

export type RegionalPrivacyText = Record<"eu" | "us" | "other", string>;

export function RegionalPrivacyLinkClient({ text, className, leavesHost = false }: { text: RegionalPrivacyText; className?: string; leavesHost?: boolean }) {
  const region = usePrivacyRegion();
  const link = {
    tr: { href: "/kvkk", label: "KVKK" }, // i18n-lint-disable-line -- the Turkish law's own name
    eu: { href: "/privacy#gdpr", label: text.eu },
    us: { href: "/privacy#us", label: text.us },
    other: { href: "/privacy#regional", label: text.other },
  }[region ?? "other"];
  // On the docs and status hosts this address is redirected to the apex. A next/link there would prefetch
  // across origins, which the browser blocks and logs; a plain anchor loads the page when it is asked for.
  const Anchor = leavesHost ? LocaleAnchor : LocaleLink;
  return (
    <Anchor href={link.href} className={className}>
      {link.label}
    </Anchor>
  );
}
