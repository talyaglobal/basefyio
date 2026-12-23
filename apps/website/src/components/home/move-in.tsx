import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { docsUrl } from "@/lib/public-hosts";
import { getAppSignupUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";

/*
 * The three ways in. Sources: auth.mdx "Users imported from Supabase", the migration answer in
 * lib/geo/profile.ts (which sources, and that they are switched on per installation or team), and
 * api.mdx "Importing a CSV, Excel or JSON file".
 */
/** Each way's words are home.moveIn.<id>. */
const WAYS = [
  { id: "supabase", href: "/guides/migrate-from-supabase" },
  { id: "database", href: getAppSignupUrl() },
  { id: "file", href: docsUrl("/docs/api#importing-a-csv-excel-or-json-file") },
] as const;

/** Block 5: bringing existing data, as three plain columns under one hairline. */
export function MoveIn() {
  const t = useTranslations("home.moveIn");
  return (
    <Section spacing="spacious" aria-labelledby="move-in-title" data-home-section="move-in">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading id="move-in-title" title={t("title")} />
        <ul className="grid grid-cols-1 gap-8 md:grid-cols-3 md:gap-10">
          {WAYS.map((w) => (
            <li key={w.id} className="flex flex-col gap-2 border-t border-border-strong pt-5">
              <h3 className="text-title-sm text-foreground">{t(`${w.id}.title`)}</h3>
              <p className="text-pretty text-body text-muted-foreground">{t(`${w.id}.text`)}</p>
              <Link href={w.href} className="mt-auto inline-flex items-center gap-1 self-start pt-2 text-body">
                {t(`${w.id}.link`)}
                <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
              </Link>
            </li>
          ))}
        </ul>
      </Container>
    </Section>
  );
}
