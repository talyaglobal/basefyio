import type { ReactNode } from "react";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Prose } from "@/ui/prose";
import { Section } from "@/ui/section";
import type { Theme } from "./theme-pair";

/**
 * Renders the same content twice, light above dark, each at the full width of the container.
 * For specimens that need the room of a page (stages, windows, the glyph sheet).
 */
export function ThemeStack({ children }: { children: (theme: Theme) => ReactNode }) {
  return (
    <div className="flex flex-col">
      {(["light", "dark"] as const).map((theme) => (
        <div
          key={theme}
          data-theme={theme}
          data-specimen-panel={theme}
          className="bf-scope min-w-0 border border-border bg-background p-5 text-foreground md:p-10 [&+&]:border-t-0"
        >
          <p className="mb-8 text-body-sm text-muted-foreground">{theme === "light" ? "Light theme" : "Dark theme"}</p>
          <div className="flex flex-col gap-14">{children(theme)}</div>
        </div>
      ))}
    </div>
  );
}

export interface WideSpecimenProps {
  id: string;
  title: string;
  intro: ReactNode;
  children: (theme: Theme) => ReactNode;
}

/** A specimen band whose content is shown light above dark at full width. */
export function WideSpecimen({ id, title, intro, children }: WideSpecimenProps) {
  return (
    <Section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4">
      <Container size="wide" className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Heading level={2} size="doc-h2" id={`${id}-title`}>
            {title}
          </Heading>
          <Prose>{intro}</Prose>
        </div>
        <ThemeStack>{children}</ThemeStack>
      </Container>
    </Section>
  );
}
