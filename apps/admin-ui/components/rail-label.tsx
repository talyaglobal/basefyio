import type { CSSProperties } from 'react';
import { useLocale } from 'next-intl';

// Scripts written top to bottom: turned around like a Latin label, their characters stand on their heads.
const VERTICAL_SCRIPTS = new Set(['ja', 'ko', 'zh-Hans']);

/** The way a label runs along a narrow strip: upright characters in CJK, a line read from below elsewhere. */
export function railLabelStyle(locale: string): CSSProperties {
  return VERTICAL_SCRIPTS.has(locale)
    ? { writingMode: 'vertical-rl' }
    : { writingMode: 'vertical-rl', transform: 'rotate(180deg)' };
}

/** A vertical label in the strip of a closed side panel; on a phone the panel is a round button with room for its icon alone. */
export function RailLabel({ children }: { children: string }) {
  return (
    <span className="whitespace-nowrap text-xs font-semibold text-muted-foreground max-md:sr-only" style={railLabelStyle(useLocale())}>
      {children}
    </span>
  );
}
