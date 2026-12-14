import { Breadcrumb } from "@/ui/breadcrumb";
import { InlineCode } from "@/ui/inline-code";
import { Link } from "@/ui/link";
import { Group, SpecimenSection } from "../_components/specimen-section";

export function NavigationSection() {
  return (
    <SpecimenSection
      id="navigation"
      title="Navigation pieces"
      intro={
        <p>
          The parts the page shell is built from in a later phase. The header and footer are not part of this
          system yet.
        </p>
      }
    >
      {() => (
        <>
          <Group title="Breadcrumb" note="Ancestors are links; the current page is plain text.">
            <Breadcrumb
              items={[
                { label: "Docs", href: "/docs" },
                { label: "Security", href: "/docs/security" },
                { label: "Row Level Security" },
              ]}
            />
          </Group>
          <Group title="Skip link" note="The first focusable element of every page.">
            <p className="text-body text-foreground">
              This page has one: press Tab once after loading it, and a link to the content appears in the top-left
              corner. It points at <InlineCode>#main</InlineCode>.
            </p>
          </Group>
          <Group title="Text link">
            <p className="text-body text-foreground">
              Links are cobalt and underlined, inside sentences and alone: <Link href="/docs">Read the docs</Link>.
            </p>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
