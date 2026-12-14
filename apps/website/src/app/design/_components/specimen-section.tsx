import type { ReactNode } from "react";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Prose } from "@/ui/prose";
import { Section } from "@/ui/section";
import { ThemePair, type Theme } from "./theme-pair";

export interface SpecimenSectionProps {
  id: string;
  title: string;
  /** One or two plain sentences: what the section shows and the rule that governs it. */
  intro: ReactNode;
  children: (theme: Theme) => ReactNode;
}

/** One band of the specimen: a heading, an intro, then light and dark side by side. */
export function SpecimenSection({ id, title, intro, children }: SpecimenSectionProps) {
  return (
    <Section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4">
      <Container size="wide" className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Heading level={2} size="doc-h2" id={`${id}-title`}>
            {title}
          </Heading>
          <Prose>{intro}</Prose>
        </div>
        <ThemePair>{children}</ThemePair>
      </Container>
    </Section>
  );
}

/** A labelled group inside a theme panel. */
export function Group({ title, children, note }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <Heading level={3} size="title-sm">
          {title}
        </Heading>
        {note ? <p className="text-body-sm text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </div>
  );
}
