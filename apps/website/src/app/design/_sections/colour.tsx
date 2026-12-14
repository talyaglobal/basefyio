import { colors, palette } from "@basefyio/ui/tokens";
import type { ColorName, PaletteStep } from "@basefyio/ui/tokens";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { InlineCode } from "@/ui/inline-code";
import { contrast, formatRatio } from "../_lib/contrast";
import { Group, SpecimenSection } from "../_components/specimen-section";
import type { Theme } from "../_components/theme-pair";

interface StepRow {
  step: PaletteStep;
  vars: ColorName[];
  role: string;
  /** The minimum against the app ground, or null where none applies (grounds, decoration). */
  min: 4.5 | 3 | null;
}

const NEUTRALS: StepRow[] = [
  { step: "n1", vars: ["background", "card", "primary-foreground"], role: "App ground", min: null },
  { step: "n2", vars: ["subtle"], role: "Subtle ground, code blocks; floating layers in the dark theme", min: null },
  { step: "n3", vars: ["muted", "secondary"], role: "Component ground", min: null },
  { step: "n4", vars: ["hover", "accent"], role: "Hover", min: null },
  { step: "n5", vars: ["active"], role: "Active, pressed", min: null },
  { step: "n6", vars: ["border"], role: "Hairline, decorative only", min: null },
  { step: "n7", vars: ["border-strong"], role: "Stronger rule, decorative only", min: null },
  { step: "n8", vars: ["input"], role: "Control edge: the only border of inputs, selects, checkboxes", min: 3 },
  { step: "n9", vars: ["faint"], role: "Icons, placeholder", min: 4.5 },
  { step: "n11", vars: ["muted-foreground"], role: "Secondary text", min: 4.5 },
  { step: "n12", vars: ["foreground", "primary"], role: "Primary text, primary button fill", min: 4.5 },
  { step: "cobalt", vars: ["link", "ring"], role: "Link text, focus ring, selected-tab rule, checked control", min: 4.5 },
  { step: "cobalt-tint", vars: ["selected"], role: "Selection fill", min: null },
];

const TONES = ["success", "warning", "danger", "info", "neutral"] as const;
const SYNTAX = ["keyword", "string", "number", "function", "comment"] as const;
const CHARTS: Array<{ n: 1 | 2 | 3 | 4 | 5 | 6; from: string }> = [
  { n: 1, from: "ink (n12)" },
  { n: 2, from: "cobalt" },
  { n: 3, from: "syntax function" },
  { n: 4, from: "syntax number" },
  { n: 5, from: "syntax keyword" },
  { n: 6, from: "syntax string" },
];

function Swatch({ variable }: { variable: ColorName }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-5 w-8 border border-border-strong align-middle"
      style={{ backgroundColor: `hsl(var(--${variable}))` }}
    />
  );
}

function Ratio({ fg, bg, min }: { fg: string; bg: string; min: number | null }) {
  const r = contrast(fg, bg);
  return (
    <>
      {formatRatio(r)}
      {min ? <span className="text-muted-foreground"> / {min}:1</span> : null}
    </>
  );
}

export function ColourSection() {
  return (
    <SpecimenSection
      id="colour"
      title="Colour"
      intro={
        <p>
          Warm grey paper, ink text and one accent. Cobalt marks what can be clicked, focused or selected and
          nothing else; it is never a button fill, a heading, an icon or the logo. Every hex value and contrast
          ratio below is computed from <InlineCode>packages/ui/tokens.json</InlineCode> at build time.
        </p>
      }
    >
      {(theme: Theme) => {
        const c = colors[theme];
        const p = palette[theme];
        const ground = c.background;
        return (
          <>
            <Group
              title="Neutral steps and roles"
              note="Contrast against the app ground (n1), then the minimum the role needs. Grounds and decorative rules have none."
            >
              <Table caption={`Neutral steps, ${theme} theme`} density="compact">
                <THead>
                  <Tr>
                    <Th>Swatch</Th>
                    <Th>Step</Th>
                    <Th>Variables</Th>
                    <Th>Role</Th>
                    <Th>Hex</Th>
                    <Th numeric>Contrast</Th>
                  </Tr>
                </THead>
                <TBody>
                  {NEUTRALS.map((row) => (
                    <Tr key={row.step}>
                      <Td>
                        <Swatch variable={row.vars[0]} />
                      </Td>
                      <Td className="whitespace-nowrap">{row.step}</Td>
                      <Td mono className="text-muted-foreground">
                        {row.vars.map((v) => `--${v}`).join(" ")}
                      </Td>
                      <Td className="min-w-[12rem]">{row.role}</Td>
                      <Td mono>{p[row.step]}</Td>
                      <Td numeric>
                        <Ratio fg={p[row.step]} bg={ground} min={row.min} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Group>

            <Group
              title="Tones"
              note="Text is also the solid fill. The border is decorative: each channel 30% of the way from the tint to the text. Info is neutral on purpose: blue means interactive."
            >
              <Table caption={`Tones, ${theme} theme`} density="compact">
                <THead>
                  <Tr>
                    <Th>Tone</Th>
                    <Th>Sample</Th>
                    <Th>Text</Th>
                    <Th>Subtle</Th>
                    <Th>Border</Th>
                    <Th numeric>Text on ground</Th>
                    <Th numeric>Text on subtle</Th>
                  </Tr>
                </THead>
                <TBody>
                  {TONES.map((tone) => (
                    <Tr key={tone}>
                      <Th scope="row">{tone}</Th>
                      <Td>
                        <span
                          className="inline-flex h-6 items-center rounded-[4px] border px-1.5 text-caption"
                          style={{
                            color: `hsl(var(--${tone}-text))`,
                            backgroundColor: `hsl(var(--${tone}-subtle))`,
                            borderColor: `hsl(var(--${tone}-border))`,
                          }}
                        >
                          Sample
                        </span>
                      </Td>
                      <Td mono>{c[`${tone}-text`]}</Td>
                      <Td mono>{c[`${tone}-subtle`]}</Td>
                      <Td mono>{c[`${tone}-border`]}</Td>
                      <Td numeric>
                        <Ratio fg={c[`${tone}-text`]} bg={ground} min={4.5} />
                      </Td>
                      <Td numeric>
                        <Ratio fg={c[`${tone}-text`]} bg={c[`${tone}-subtle`]} min={4.5} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Group>

            <Group
              title="Syntax"
              note="No blue in code: blue would read as a link. Contrast against the code block ground (n2)."
            >
              <Table caption={`Syntax colours, ${theme} theme`} density="compact">
                <THead>
                  <Tr>
                    <Th>Swatch</Th>
                    <Th>Variable</Th>
                    <Th>Hex</Th>
                    <Th numeric>On code ground</Th>
                  </Tr>
                </THead>
                <TBody>
                  {SYNTAX.map((s) => (
                    <Tr key={s}>
                      <Td>
                        <Swatch variable={`syntax-${s}`} />
                      </Td>
                      <Td mono>--syntax-{s}</Td>
                      <Td mono>{c[`syntax-${s}`]}</Td>
                      <Td numeric>
                        <Ratio fg={c[`syntax-${s}`]} bg={c.subtle} min={4.5} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Group>

            <Group title="Chart series" note="Ink, cobalt and the syntax hues, in this order. Every series at least 3:1 against the ground.">
              <Table caption={`Chart series, ${theme} theme`} density="compact">
                <THead>
                  <Tr>
                    <Th>Swatch</Th>
                    <Th>Variable</Th>
                    <Th>Built from</Th>
                    <Th>Hex</Th>
                    <Th numeric>On ground</Th>
                  </Tr>
                </THead>
                <TBody>
                  {CHARTS.map(({ n, from }) => (
                    <Tr key={n}>
                      <Td>
                        <Swatch variable={`chart-${n}`} />
                      </Td>
                      <Td mono>--chart-{n}</Td>
                      <Td>{from}</Td>
                      <Td mono>{c[`chart-${n}`]}</Td>
                      <Td numeric>
                        <Ratio fg={c[`chart-${n}`]} bg={ground} min={3} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Group>
          </>
        );
      }}
    </SpecimenSection>
  );
}
