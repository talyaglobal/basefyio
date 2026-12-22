import { ArrowRight } from "lucide-react";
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
const WAYS = [
  {
    title: "From Supabase",
    text: "Import the schema, the data and the users, who keep their ids. With the database password, they keep their passwords too.",
    link: { label: "Migration guide", href: "/guides/migrate-from-supabase" },
  },
  {
    title: "From another database",
    text: "PostgreSQL, MySQL, MariaDB, SQL Server, MongoDB, Couchbase, Appwrite and PocketBase, where the source is switched on for your team. The source is only read.",
    link: { label: "Start with a new project", href: getAppSignupUrl() },
  },
  {
    title: "From a file",
    text: "Load a CSV, Excel or JSON file into a table, or turn a whole spreadsheet into tables with Sheet to App.",
    link: { label: "Import a file", href: docsUrl("/docs/api#importing-a-csv-excel-or-json-file") },
  },
];

/** Block 5: bringing existing data, as three plain columns under one hairline. */
export function MoveIn() {
  return (
    <Section spacing="spacious" aria-labelledby="move-in-title" data-home-section="move-in">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading id="move-in-title" title="Bring the data you already have" />
        <ul className="grid grid-cols-1 gap-8 md:grid-cols-3 md:gap-10">
          {WAYS.map((w) => (
            <li key={w.title} className="flex flex-col gap-2 border-t border-border-strong pt-5">
              <h3 className="text-title-sm text-foreground">{w.title}</h3>
              <p className="text-pretty text-body text-muted-foreground">{w.text}</p>
              <Link href={w.link.href} className="mt-auto inline-flex items-center gap-1 self-start pt-2 text-body">
                {w.link.label}
                <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
              </Link>
            </li>
          ))}
        </ul>
      </Container>
    </Section>
  );
}
