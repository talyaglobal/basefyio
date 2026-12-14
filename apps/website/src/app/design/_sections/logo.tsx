import type { ReactNode } from "react";
import { Logo, LOGO_MIN_HEIGHT } from "@/ui/logo";
import { Group, SpecimenSection } from "../_components/specimen-section";

/** Wordmark: clear space is the x-height, about 0.56 of the wordmark's box height. */
const WORDMARK_CLEAR = 0.56;
/** Mark: clear space is a quarter of its width. */
const MARK_CLEAR = 0.25;

function ClearSpace({ children, pad }: { children: ReactNode; pad: number }) {
  return (
    <div className="inline-flex border border-dashed border-border-strong" style={{ padding: `${pad}px` }}>
      {children}
    </div>
  );
}

export function LogoSection() {
  return (
    <SpecimenSection
      id="logo"
      title="Logo"
      intro={
        <p>
          The wordmark wherever the name is shown; the mark only where there is no room for it. Never both side by
          side: the mark is the first letter of the wordmark. One colour, ink on paper or the reverse; never cobalt,
          never a tone, never a gradient or a tile in the interface. {/* design-lint-disable-line gradient -- the specimen names the rule it states */}
        </p>
      }
    >
      {() => (
        <>
          <Group title="Wordmark" note="32, 20 and 12px high. 12px is the minimum.">
            <div className="flex flex-wrap items-end gap-8">
              <Logo height={32} />
              <Logo height={20} />
              <Logo height={LOGO_MIN_HEIGHT.wordmark} />
            </div>
          </Group>
          <Group title="Mark" note="48, 24 and 16px. 16px is the minimum; there the baseline rule is exactly one pixel.">
            <div className="flex flex-wrap items-end gap-8">
              <Logo variant="mark" height={48} />
              <Logo variant="mark" height={24} />
              <Logo variant="mark" height={LOGO_MIN_HEIGHT.mark} />
            </div>
          </Group>
          <Group title="Clear space" note="The dashed line is the clear space: the x-height around the wordmark, a quarter of the width around the mark.">
            <div className="flex flex-wrap items-start gap-8">
              <ClearSpace pad={Math.round(32 * WORDMARK_CLEAR)}>
                <Logo height={32} />
              </ClearSpace>
              <ClearSpace pad={Math.round(48 * MARK_CLEAR)}>
                <Logo variant="mark" height={48} />
              </ClearSpace>
            </div>
          </Group>
          <Group title="In a line of text" note="The wordmark sits on the baseline of the text around it.">
            <p className="text-title-sm text-foreground">
              Set inside a sentence, <Logo height={16} alignBaseline /> stands on the same baseline as the words.
            </p>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
