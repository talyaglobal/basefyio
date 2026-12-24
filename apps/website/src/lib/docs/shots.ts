import type { ShotName } from "@/lib/shots";

/**
 * The documentation pages that show the dashboard page they describe, with the message that
 * describes the picture. A page without a matching screen has no picture.
 */
const DOC_SHOTS = {
  index: { shot: "overview", alt: "home.showcase.views.overview.alt" },
  quickstart: { shot: "tables", alt: "home.hero.slides.table.alt" },
  "data-engine": { shot: "sql", alt: "home.hero.slides.sql.alt" },
  api: { shot: "rest", alt: "home.hero.slides.rest.alt" },
  auth: { shot: "auth", alt: "home.hero.slides.auth.alt" },
  storage: { shot: "storage", alt: "home.hero.slides.storage.alt" },
  realtime: { shot: "realtime", alt: "home.hero.slides.realtime.alt" },
  backups: { shot: "backup", alt: "home.hero.slides.backup.alt" },
  branches: { shot: "branches", alt: "docs.shots.branches" },
  advisors: { shot: "advisors", alt: "home.hero.slides.advisors.alt" },
} as const satisfies Record<string, { shot: ShotName; alt: string }>;

export type DocShotEntry = (typeof DOC_SHOTS)[keyof typeof DOC_SHOTS];

export function docShotFor(slug: string): DocShotEntry | undefined {
  return Object.hasOwn(DOC_SHOTS, slug) ? DOC_SHOTS[slug as keyof typeof DOC_SHOTS] : undefined;
}

export const DOC_SHOT_SLUGS = Object.keys(DOC_SHOTS);
