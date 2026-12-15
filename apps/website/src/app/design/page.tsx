import { Container } from "@/ui/container";
import { DocLine } from "@/ui/doc-line";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SkipLink } from "@/ui/skip-link";
import { ColourSection } from "./_sections/colour";
import { CodeSection } from "./_sections/code";
import { ControlsSection } from "./_sections/controls";
import { GlyphsSection } from "./_sections/glyphs";
import {
  AccordionSection,
  CareersFormSection,
  MarketingControlsSection,
  StageSection,
  WindowsSection,
} from "./_sections/marketing";
import { CalloutsSection, QuestionsSection, TabsSection } from "./_sections/disclosure";
import { LogoSection } from "./_sections/logo";
import { NavigationSection } from "./_sections/navigation";
import { MotionSection, NeverSection } from "./_sections/rules";
import { SignatureSection } from "./_sections/signature";
import { StatusSection } from "./_sections/status";
import { TablesSection } from "./_sections/tables";
import { TypeSection } from "./_sections/type";

const CONTENTS = [
  { id: "glyphs", label: "Glyphs" },
  { id: "stage", label: "Stage, windows and pill tabs" },
  { id: "windows", label: "Windows" },
  { id: "buttons", label: "Buttons, badges and pills" },
  { id: "accordion", label: "Section heading and accordion" },
  { id: "form-additions", label: "File drop and form additions" },
  { id: "colour", label: "Colour" },
  { id: "type", label: "Type" },
  { id: "controls", label: "Controls" },
  { id: "status", label: "Status" },
  { id: "tables", label: "Tables" },
  { id: "code", label: "Code" },
  { id: "signature", label: "Source line, fact, document line, limits" },
  { id: "callouts", label: "Callouts" },
  { id: "tabs", label: "Tabs" },
  { id: "questions", label: "Questions and answers" },
  { id: "navigation", label: "Navigation pieces" },
  { id: "logo", label: "Logo" },
  { id: "motion", label: "Motion" },
  { id: "never", label: "Never" },
];

const UPDATED = "2026-12-15";

/*
 * Rendered once at build time. Besides speed this matters for honesty: a Fact or Exchange
 * without a source throws while rendering, and on a static page that fails `next build`
 * instead of a request. (The root layout reads request headers for its metadata, which would
 * otherwise make every page dynamic; with force-static they read as empty and the layout
 * falls back to the configured site URL.)
 */
export const dynamic = "force-static";

export default function DesignPage() {
  const version = process.env.NEXT_PUBLIC_RELEASE_VERSION ?? "unknown";
  return (
    <>
      <SkipLink />
      <main id="main">
        <Section rule={false} className="pb-10 md:pb-12">
          <Container size="wide" className="flex flex-col gap-4">
            <Heading level={1} size="doc-h1">
              Design system
            </Heading>
            <Lead>
              The tokens and components every basefyio page is built from, each shown in the light and the dark theme.
            </Lead>
            <DocLine
              version={{ value: version, href: "https://github.com/talyaglobal/basefyio/releases" }}
              updated={UPDATED}
              licence={{ label: "AGPL-3.0", href: "https://github.com/talyaglobal/basefyio/blob/main/LICENSE" }}
            />
            <nav aria-label="On this page" className="mt-4">
              <p className="mb-2 text-body-sm font-medium text-foreground">On this page</p>
              <ol className="grid grid-cols-1 gap-x-8 gap-y-1 text-body sm:grid-cols-2 lg:grid-cols-3">
                {CONTENTS.map((c) => (
                  <li key={c.id}>
                    <Link href={`#${c.id}`}>{c.label}</Link>
                  </li>
                ))}
              </ol>
            </nav>
          </Container>
        </Section>
        <GlyphsSection />
        <StageSection />
        <WindowsSection />
        <MarketingControlsSection />
        <AccordionSection />
        <CareersFormSection />
        <ColourSection />
        <TypeSection />
        <ControlsSection />
        <StatusSection />
        <TablesSection />
        <CodeSection />
        <SignatureSection version={version} />
        <CalloutsSection />
        <TabsSection />
        <QuestionsSection />
        <NavigationSection />
        <LogoSection />
        <MotionSection />
        <NeverSection />
      </main>
    </>
  );
}
