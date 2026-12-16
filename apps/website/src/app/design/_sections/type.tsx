import { fontSize, type FontSizeName } from "@basefyio/ui/tokens";
import { Heading } from "@/ui/heading";
import { InlineCode } from "@/ui/inline-code";
import { Kbd } from "@/ui/kbd";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { cx } from "@/ui/cx";
import { Group, SpecimenSection } from "../_components/specimen-section";

/** The class each named size maps to. Written out so Tailwind sees every name. */
const SIZE_CLASS: Record<FontSizeName, string> = {
  caption: "text-caption",
  "body-sm": "text-body-sm",
  body: "text-body",
  "title-sm": "text-title-sm",
  title: "text-title",
  code: "text-code",
  prose: "text-prose",
  "prose-lg": "text-prose-lg",
  lead: "text-lead",
  "doc-h3": "text-doc-h3",
  "doc-h2": "text-doc-h2",
  "doc-h1": "text-doc-h1",
  "site-h2": "text-site-h2",
  "site-h2-lg": "text-site-h2-lg",
  "site-h1": "text-site-h1",
  "display-sm": "text-display-sm",
  display: "text-display",
  "md-headline-small": "text-md-headline-small",
  "md-title-large": "text-md-title-large",
  "md-title-medium": "text-md-title-medium",
  "md-title-small": "text-md-title-small",
  "md-body-large": "text-md-body-large",
  "md-body-medium": "text-md-body-medium",
  "md-body-small": "text-md-body-small",
  "md-label-large": "text-md-label-large",
  "md-label-medium": "text-md-label-medium",
  "md-label-small": "text-md-label-small",
};

interface Sample {
  name: FontSizeName;
  use: string;
  text: string;
  mono?: boolean;
}

const SCALES: Array<{ surface: string; samples: Sample[] }> = [
  {
    surface: "Site",
    samples: [
      { name: "display", use: "Home hero headline (lg and up)", text: "Every project gets its own SQL database" },
      { name: "site-h1", use: "Page title; hero headline from md", text: "A reference manual, set in one typeface" },
      { name: "display-sm", use: "Hero headline below md", text: "One project, every part of a backend" },
      { name: "site-h2-lg", use: "Section title from md", text: "Hosted by us, or on your own servers" },
      { name: "site-h2", use: "Section title below md", text: "Every table says where its numbers come from" },
      { name: "lead", use: "Opening paragraph", text: "The page leads with one plain sentence that says what the thing is." },
      { name: "prose-lg", use: "Body", text: "Sentences carry the argument; tables carry the figures; code shows the call and what came back." },
    ],
  },
  {
    surface: "Docs",
    samples: [
      { name: "doc-h1", use: "Page title", text: "Row Level Security" },
      { name: "doc-h2", use: "Section", text: "Write a policy for each role" },
      { name: "doc-h3", use: "Subsection", text: "Policies that read the signed-in user" },
      { name: "prose", use: "Body, about 68 characters a line", text: "A policy is a condition every row must meet before a role can read or change it." },
      { name: "code", use: "Code blocks", text: "select id, title from posts where status = 'published';", mono: true },
    ],
  },
  {
    surface: "Dashboard",
    samples: [
      { name: "title", use: "Page title", text: "Database" },
      { name: "title-sm", use: "Section", text: "Tables" },
      { name: "body", use: "Labels, controls", text: "Table name" },
      { name: "body-sm", use: "Base text, table cells", text: "Use lowercase names with underscores between words." },
      { name: "caption", use: "Smallest text, badges", text: "Updated 2 minutes ago" },
    ],
  },
];

function spec(name: FontSizeName): string {
  const [size, line, weight, tracking] = fontSize[name];
  return [`${size}/${line}`, weight ? String(weight) : "400", tracking].filter(Boolean).join(" · ");
}

const PROPORTIONAL = ["1,111.10", "48,960.00", "702.45", "11,280.07"];

export function TypeSection() {
  return (
    <SpecimenSection
      id="type"
      title="Type"
      intro={
        <p>
          Inter for everything a person reads (Manrope for website headings), at weights 400, 500 and 600. Source Code Pro only for what
          a person types or a machine prints: code, commands, paths, keys, IDs. Sentence case everywhere.
        </p>
      }
    >
      {() => (
        <>
          {SCALES.map((scale) => (
            <Group key={scale.surface} title={`${scale.surface} scale`}>
              <dl className="flex flex-col">
                {scale.samples.map((s) => (
                  <div
                    key={s.name}
                    className="grid grid-cols-1 gap-1 border-t border-border py-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4"
                  >
                    <dt className="text-body-sm text-muted-foreground">
                      <span className="text-foreground">{s.name}</span>
                      <br />
                      <span>{spec(s.name)}</span>
                      <br />
                      {s.use}
                    </dt>
                    <dd className={cx(SIZE_CLASS[s.name], "min-w-0 text-foreground", s.mono && "font-bf-mono [overflow-wrap:anywhere]")}>
                      {s.text}
                    </dd>
                  </div>
                ))}
              </dl>
            </Group>
          ))}

          <Group title="Weights" note="400 for reading, 500 for labels and table headers, 600 for headings. Nothing heavier.">
            <div className="flex flex-col gap-1 text-title-sm">
              <p className="font-normal">400 The baseline carries whatever is set on it next.</p>
              <p className="font-medium">500 The baseline carries whatever is set on it next.</p>
              <p className="font-semibold">600 The baseline carries whatever is set on it next.</p>
            </div>
          </Group>

          <Group
            title="Numerals"
            note="Tabular numerals only in numeric table cells and number inputs, so digits line up; captions, text cells and prose keep proportional figures. Tabular changes the digits only: the period, comma and colon keep their normal width. No slashed zero in the sans."
          >
            <div className="grid grid-cols-2 gap-6 text-body">
              <div>
                <p className="mb-1 text-body-sm text-muted-foreground">Proportional</p>
                <p className="flex flex-col items-end [font-variant-numeric:proportional-nums]">
                  {PROPORTIONAL.map((n) => (
                    <span key={n}>{n}</span>
                  ))}
                </p>
              </div>
              <div>
                <p className="mb-1 text-body-sm text-muted-foreground">Tabular</p>
                <p className="flex flex-col items-end tabular-nums">
                  {PROPORTIONAL.map((n) => (
                    <span key={n}>{n}</span>
                  ))}
                </p>
              </div>
            </div>
          </Group>

          <Group title="Turkish and mono" note="Both families carry the Turkish letters. Mono ligatures are off: operators stay as typed.">
            <p className="text-prose-lg" lang="tr">
              İstanbul, Iğdır, Şişli, Ağrı, Çanakkale, Ödemiş, Üsküdar: ılık bir şubat günü.
            </p>
            <p className="text-prose-lg font-semibold" lang="tr">
              İ ı Ş ş Ğ ğ Ç ç Ö ö Ü ü
            </p>
            <pre className="overflow-x-auto text-code text-foreground">
              <code>{"a != b && c >= d -> e => f  // 0O 1lI"}</code>
            </pre>
          </Group>

          <Group title="Text elements" note="Heading level and size are separate props. Links are cobalt and always underlined.">
            <div className="flex flex-col gap-4">
              <Heading level={4} size="doc-h2">
                Install the JavaScript client
              </Heading>
              <Lead>Install the package, then create a client with your project ID and anon key.</Lead>
              <Prose>
                <p>
                  Run <InlineCode>npm install basefyio-js</InlineCode> in your project, then follow the{" "}
                  <Link href="/docs/quickstart">Quickstart</Link>. Pass your own project ID where the example says{" "}
                  <InlineCode className="italic">your-project-id</InlineCode>: values you replace are set in mono italic.
                </p>
                <p>
                  Press <Kbd>Ctrl</Kbd> + <Kbd>C</Kbd> to stop a command that is still running.
                </p>
                <ul>
                  <li>Lists use a faint marker.</li>
                  <li>Items keep a small gap between them.</li>
                </ul>
              </Prose>
            </div>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
