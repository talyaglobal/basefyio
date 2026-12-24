"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePrivacyRegion } from "@/components/use-privacy-region";
import type { PrivacyRegion } from "@/lib/privacy-region";
import { Details } from "@/ui/details";
import { Heading } from "@/ui/heading";

export interface RegionalNotice {
  id: string;
  region: PrivacyRegion;
  title: string;
  body: ReactNode;
}

/** The notices for some regions; the one of the reader's region is open. Its words come from the page (legal.privacy.regional). */
export function RegionalPrivacy({ title, text, notices }: { title: string; text: string; notices: RegionalNotice[] }) {
  const region = usePrivacyRegion();
  const [anchor, setAnchor] = useState("");
  useEffect(() => {
    const read = () => setAnchor(window.location.hash.slice(1));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  return (
    <section id="regional" className="mt-12">
      <Heading level={2} size="doc-h2" className="mb-2">
        {title}
      </Heading>
      <p className="mb-4">{text}</p>
      <div className="border-t-[1.5px] border-foreground">
        {notices.map((n) => (
          <Details
            key={`${n.id}-${region === n.region}-${anchor === n.id}`}
            id={n.id}
            defaultOpen={region === n.region || anchor === n.id}
            summary={n.title}
          >
            {n.body}
          </Details>
        ))}
      </div>
    </section>
  );
}
