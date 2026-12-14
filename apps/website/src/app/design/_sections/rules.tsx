import { InlineCode } from "@/ui/inline-code";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { SpecimenSection } from "../_components/specimen-section";

const MOTION = [
  { what: "Colour and border change on hover and focus", duration: "110 ms", token: "duration-fast", note: "Colour and border only; nothing moves or scales." },
  { what: "Menu, popover, tooltip appearing", duration: "110 ms", token: "duration-fast", note: "Fades in with a 4px shift towards its place." },
  { what: "Dialog, disclosure", duration: "150 ms", token: "duration-moderate", note: "Opening and closing." },
  { what: "Spinner, progress bar, skeleton", duration: "While waiting", token: "", note: "Only while something is loading." },
  { what: "Scrolling, page load", duration: "None", token: "", note: "Nothing animates in as it scrolls into view." },
];

export function MotionSection() {
  return (
    <SpecimenSection
      id="motion"
      title="Motion"
      intro={
        <p>
          The complete list. Anything not in it does not move. Under reduced motion, all of it is off.
        </p>
      }
    >
      {() => (
        <Table caption="Everything that moves" density="default">
          <THead>
            <Tr>
              <Th>What</Th>
              <Th numeric>Duration</Th>
              <Th>Token</Th>
              <Th>Note</Th>
            </Tr>
          </THead>
          <TBody>
            {MOTION.map((m) => (
              <Tr key={m.what}>
                <Td className="min-w-[11rem]">{m.what}</Td>
                <Td numeric>{m.duration}</Td>
                <Td mono className="whitespace-nowrap">
                  {m.token}
                </Td>
                <Td className="min-w-[12rem] text-muted-foreground">{m.note}</Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
    </SpecimenSection>
  );
}

export function NeverSection() {
  return (
    <SpecimenSection
      id="never"
      title="Never"
      intro={<p>What the system leaves out on purpose. A design lint will look for these in code.</p>}
    >
      {() => (
        <Prose>
          <p>
            No gradients, no text clipped to a background, no blur, no noise layers. No shadows except on floating {/* design-lint-disable-line blur -- the specimen names the rule it states */}
            layers (menus, popovers, dialogs, toasts). No radius above 12px; tables keep square corners.
          </p>
          <p>
            Nothing scales, slides or rotates on hover, nothing pulses, pings or bounces, and nothing waits for the
            reader to scroll before it appears. <InlineCode>transition-all</InlineCode> is not used: say which {/* design-lint-disable-line transition-all -- the specimen names the rule it states */}
            property changes.
          </p>
          <p>
            No uppercase labels with letter-spacing, no text below 12px, nothing heavier than weight 600, no pixel
            sizes outside the named scale. Mono appears only in code and machine text, never in headings, labels,
            buttons, prices or dates.
          </p>
          <p>
            No raw palette colours and no hex values outside the token file; no pure black or pure white. Buttons,
            tables and selects come from the components, not raw elements. There is one header component.
          </p>
          <p>
            No emoji, no icons in coloured squares, no illustrations, and no mock interface or terminal output that a
            capture script did not record. No figure without a source link; no logo walls, testimonials or award
            badges.
          </p>
          <p>
            One primary button per view. No centred hero, no pill above a heading, no grid of identical cards, no
            italic serif headings, no dotted grid backgrounds, no &ldquo;01 / 02&rdquo; section numbers.
          </p>
          <p>
            In copy: no &ldquo;next-gen&rdquo;, &ldquo;blazing&rdquo;, &ldquo;seamless&rdquo;, &ldquo;built for {/* design-lint-disable-line banned-copy -- the specimen names the rule it states */}
            developers&rdquo;, &ldquo;in minutes&rdquo;, and no comparison that presents basefyio as a stand-in for {/* design-lint-disable-line banned-copy -- the specimen names the rule it states */}
            another product.
          </p>
        </Prose>
      )}
    </SpecimenSection>
  );
}
