"use client";

import Link from "next/link";
import { usePrivacyRegion } from "@/components/use-privacy-region";

const LINKS = {
  tr: { href: "/kvkk", label: "KVKK" },
  eu: { href: "/privacy#gdpr", label: "GDPR" },
  us: { href: "/privacy#us", label: "US privacy rights" },
} as const;

export function RegionalPrivacyLink({ className }: { className?: string }) {
  const region = usePrivacyRegion();
  const link = region ? LINKS[region] : { href: "/privacy#regional", label: "Regional privacy" };
  return (
    <Link href={link.href} className={className}>
      {link.label}
    </Link>
  );
}
