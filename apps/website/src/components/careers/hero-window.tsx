import { useTranslations } from "next-intl";
import type { ChangelogReading } from "@/lib/platform-data";
import { padVersion } from "@/lib/version-format";
import { Stage } from "@/ui/stage";
import { Window } from "@/ui/window";
import { Link } from "@/ui/link";

const FORMAT = { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" } as const;

/**
 * The hero's visual: the stage with a window on the real changelog, cropped by the stage's edge.
 * Rendered only when the changelog answered; its rows are the latest entries, as published.
 */
export function HeroWindow({ changelog, changelogUrl }: { changelog: ChangelogReading; changelogUrl: string }) {
  const t = useTranslations("careers.window");
  const common = useTranslations("careers.common");
  const rows = changelog.entries.slice(0, 7);
  return (
    <Stage className="h-[19rem] md:h-[24rem]" aria-label={t("label")}>
      <Window
        title={common("changelog")}
        toolbar={
          <Link href={changelogUrl} variant="quiet" className="px-2 text-body-sm">
            {t("open")}
          </Link>
        }
        className="absolute inset-x-5 top-8 md:inset-x-10 md:top-10"
        bodyClassName="px-1 pb-1"
      >
        <ol>
          {rows.map((entry) => (
            <li
              key={entry.slug}
              className="flex items-baseline gap-3 border-b border-border px-3 py-2.5 last:border-b-0"
            >
              <code className="w-28 shrink-0 whitespace-nowrap text-body-sm text-brand-text">{entry.version ? `v${padVersion(entry.version)}` : "—"}</code>
              <span className="min-w-0 flex-1 truncate text-body text-foreground" title={entry.title}>
                {entry.title}
              </span>
              <time dateTime={entry.date} className="hidden shrink-0 text-body-sm tabular-nums text-muted-foreground sm:block">
                {new Date(entry.date).toLocaleDateString("en-US", FORMAT)}
              </time>
            </li>
          ))}
        </ol>
      </Window>
    </Stage>
  );
}
