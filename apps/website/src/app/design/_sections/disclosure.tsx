import { Callout } from "@/ui/callout";
import { CodeBlock } from "@/ui/code-block";
import { Details } from "@/ui/details";
import { InlineCode } from "@/ui/inline-code";
import { Tabs } from "@/ui/tabs";
import { SpecimenSection } from "../_components/specimen-section";

export function CalloutsSection() {
  return (
    <SpecimenSection
      id="callouts"
      title="Callouts"
      intro={
        <p>
          A rule on the left and a label word. No fill, no icon, no box: a callout is a marked paragraph of the same
          page. Use them rarely; a page with a callout in every section has none.
        </p>
      }
    >
      {() => (
        <>
          <Callout tone="note">
            <p>
              Row Level Security applies to the anon key: turn it on and add policies before you expose a table to
              the browser.
            </p>
          </Callout>
          <Callout tone="warning">
            <p>
              A warning names a consequence the reader may not expect, before the step that causes it.
            </p>
          </Callout>
          <Callout tone="danger" label="Before you continue">
            <p>
              Danger is for data loss, downtime or a security exposure. It says what is lost and whether the step can
              be undone. The label word can be replaced, as here.
            </p>
          </Callout>
        </>
      )}
    </SpecimenSection>
  );
}

export function TabsSection() {
  return (
    <SpecimenSection
      id="tabs"
      title="Tabs"
      intro={
        <p>
          For alternatives of the same thing, such as one command for three package managers. Left and Right move
          between tabs, Home and End jump to the ends, Tab moves into the panel. Nothing is remembered between visits.
        </p>
      }
    >
      {() => (
        <Tabs
          label="Install with"
          items={[
            { id: "npm", label: "npm", content: <CodeBlock code="npm install basefyio-js" lang="bash" /> },
            { id: "pnpm", label: "pnpm", content: <CodeBlock code="pnpm add basefyio-js" lang="bash" /> },
            { id: "yarn", label: "yarn", content: <CodeBlock code="yarn add basefyio-js" lang="bash" /> },
          ]}
        />
      )}
    </SpecimenSection>
  );
}

export function QuestionsSection() {
  return (
    <SpecimenSection
      id="questions"
      title="Questions and answers"
      intro={
        <p>
          A plain list of questions on the native details element. Answers stay in the page, so the browser&apos;s
          find and search engines both see them.
        </p>
      }
    >
      {() => (
        <div className="border-t border-border">
          <Details summary="Where is this page linked from?" defaultOpen>
            <p>
              Nowhere. It is served at <InlineCode>/design</InlineCode> on the main host, is not in the sitemap and
              asks search engines not to index it.
            </p>
          </Details>
          <Details summary="Why do both themes appear at once?">
            <p>Every token and component has to work in both, and side by side is the quickest way to check.</p>
          </Details>
          <Details summary="Which fonts does it load?">
            <p>Schibsted Grotesk and JetBrains Mono, from the design package. No other route loads them yet.</p>
          </Details>
        </div>
      )}
    </SpecimenSection>
  );
}
