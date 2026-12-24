import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { LocaleLink } from "@/ui/locale-link";
import type { PublicPosting } from "@/lib/platform-data";
import { groupByTeam, metaParts } from "./posting";

/**
 * The open roles, grouped by team. A row is the title, then team, location and type; the whole
 * row is one link to the posting.
 */
export function RoleList({ items }: { items: PublicPosting[] }) {
  const t = useTranslations("careers.roles");
  const labels = useTranslations("careers.labels");
  return (
    <div className="flex flex-col gap-8">
      {groupByTeam(items).map(({ team, items: roles }) => (
        <section key={team} aria-label={t("teamLabel", { team })}>
          <h3 className="mb-1 text-body font-semibold text-foreground">
            {team} <span className="font-normal text-muted-foreground">({roles.length})</span>
          </h3>
          <ul className="border-t border-border">
            {roles.map((role) => (
              <li key={role.slug} className="border-b border-border">
                <LocaleLink
                  href={`/careers/${role.slug}`}
                  className="group -mx-3 flex items-center justify-between gap-4 rounded-[10px] px-3 py-4 transition-colors duration-fast ease-site hover:bg-subtle"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-prose font-medium text-foreground">{role.title}</span>
                    <span className="text-body-sm text-muted-foreground">{metaParts(role, labels).join(" · ")}</span>
                  </span>
                  <ArrowRight
                    aria-hidden="true"
                    size={16}
                    strokeWidth={1.5}
                    className="shrink-0 text-faint transition-colors duration-fast ease-site group-hover:text-brand-text"
                  />
                </LocaleLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
