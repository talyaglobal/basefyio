"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePrivacyRegion } from "@/components/use-privacy-region";
import type { PrivacyRegion } from "@/lib/privacy-region";
import { Details } from "@/ui/details";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";

const CONTACT = <Link href="mailto:support@talyasmart.com">support@talyasmart.com</Link>;

const NOTICES: { id: string; region: PrivacyRegion; title: string; body: ReactNode }[] = [
  {
    id: "gdpr",
    region: "eu",
    title: "European Economic Area and United Kingdom (GDPR)",
    body: (
      <>
        <p>
          Talya Smart is the controller of your account data. We rely on these legal bases under
          Article 6(1) GDPR: performing our contract with you, our legitimate interests in running a
          secure service, our legal obligations and, where required, your consent.
        </p>
        <p>
          You may ask for access to your personal data, its correction or erasure, restriction of
          processing and a portable copy, and you may object to processing. You may withdraw a
          consent at any time, which does not affect earlier processing. You also have the right to
          complain to your data protection authority.
        </p>
        <p>To use these rights, write to {CONTACT}.</p>
      </>
    ),
  },
  {
    id: "us",
    region: "us",
    title: "United States, including California",
    body: (
      <>
        <p>
          We collect identifiers (such as name, email and IP address), billing and subscription
          records, internet activity on our website and service, and the content you store in your
          projects, for the purposes described above.
        </p>
        <p>
          Depending on your state, you may ask to know and access the personal information we hold,
          to correct or delete it, to receive a portable copy, and to opt out of its sale, its
          sharing or targeted advertising. We do not sell your personal information for money, and we
          will not treat you differently for using these rights.
        </p>
        <p>
          To make a request, write to {CONTACT}. We may need to verify your identity, and an
          authorized agent may act for you.
        </p>
      </>
    ),
  },
  {
    id: "turkiye",
    region: "tr",
    title: "Türkiye (KVKK)",
    body: (
      <p>
        Personal data of people in Türkiye is processed under Law No. 6698 (KVKK). The full notice,
        in Turkish, is on the <Link href="/kvkk">KVKK Aydınlatma Metni</Link> page.
      </p>
    ),
  },
];

export function RegionalPrivacy() {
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
        Your region
      </Heading>
      <p className="mb-4">
        Additional information for some regions. The notice matching your browser&apos;s time zone is opened for you;
        you can read any of them.
      </p>
      <div className="border-t-[1.5px] border-foreground">
        {NOTICES.map((n) => (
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
