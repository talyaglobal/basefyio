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
  { step: "n1", vars: ["background", "card"], role: "App ground: white in light, deep navy in dark", min: null },
  { step: "n2", vars: ["subtle"], role: "Subtle ground, code blocks; floating layers in the dark theme", min: null },
  { step: "n3", vars: ["muted", "secondary"], role: "Component ground", min: null },
  { step: "n4", vars: ["hover", "accent"], role: "Hover", min: null },
  { step: "n5", vars: ["active"], role: "Active, pressed", min: null },
  { step: "n6", vars: ["border"], role: "Hairline, decorative only", min: null },
  { step: "n7", vars: ["border-strong"], role: "Stronger rule, decorative only", min: null },
  { step: "n8", vars: ["input"], role: "Control edge: the only border of inputs, selects, checkboxes", min: 3 },
  { step: "n9", vars: ["faint"], role: "Icons, placeholder", min: 4.5 },
  { step: "n11", vars: ["muted-foreground"], role: "Secondary text", min: 4.5 },
  { step: "n12", vars: ["foreground"], role: "Primary text and headings (navy ink)", min: 4.5 },
];

interface VarRow {
  variable: ColorName;
  role: string;
  /** The text colour measured against this fill, or null for a colour measured as text on the ground. */
  text: ColorName | null;
  min: 7 | 4.5 | 3 | null;
}

const BRAND: VarRow[] = [
  { variable: "brand", role: "Brand fill: primary buttons (--primary), chart series 1", text: "brand-foreground", min: 4.5 },
  { variable: "brand-hover", role: "Brand fill, hover", text: "brand-foreground", min: 4.5 },
  { variable: "brand-active", role: "Brand fill, pressed", text: "brand-foreground", min: 4.5 },
  { variable: "brand-text", role: "Links (--link), focus ring (--ring), selected-tab rule, checked control", text: null, min: 4.5 },
  { variable: "brand-subtle", role: "Brand tint: highlighted rows, info panels", text: "brand-text", min: 4.5 },
  { variable: "brand-subtle-strong", role: "Selection fill (--selected), active navigation item", text: "brand-text", min: 4.5 },
  { variable: "brand-border", role: "Edge of brand tints, decorative only", text: null, min: null },
];

const GOLD: VarRow[] = [
  { variable: "gold", role: "Gold accent fill: one highlight per view (a badge, a plan, a key figure)", text: "gold-foreground", min: 7 },
  { variable: "gold-hover", role: "Gold fill, hover", text: "gold-foreground", min: 7 },
  { variable: "gold-subtle", role: "Gold tint: notices that should stand out without alarm", text: "gold-text", min: 4.5 },
  { variable: "gold-border", role: "Edge of the gold tint, decorative only", text: null, min: null },
  { variable: "gold-text", role: "Gold-family text on grounds and on the gold tint", text: null, min: 4.5 },
];

const NAVY: VarRow[] = [
  { variable: "surface-navy-foreground", role: "Text on the navy surface", text: null, min: 4.5 },
  { variable: "surface-navy-muted", role: "Secondary text on the navy surface", text: null, min: 4.5 },
  { variable: "surface-navy-accent", role: "Links and the brand accent on the navy surface", text: null, min: 4.5 },
  { variable: "surface-navy-hover", role: "Hover on the navy surface", text: "surface-navy-foreground", min: 4.5 },
  { variable: "surface-navy-border", role: "Hairline on the navy surface, decorative only", text: null, min: null },
];

const TONES = ["success", "warning", "danger", "info", "neutral"] as const;
const SYNTAX = ["keyword", "string", "number", "function", "comment"] as const;
const CHARTS: Array<{ n: 1 | 2 | 3 | 4 | 5 | 6; from: string }> = [
  { n: 1, from: "cobalt (brand)" },
  { n: 2, from: "teal" },
  { n: 3, from: "gold" },
  { n: 4, from: "violet" },
  { n: 5, from: "rose" },
  { n: 6, from: "slate" },
];
/** Sample bar lengths for the chart preview, in percent. */
const BARS = [92, 74, 61, 48, 36, 22];

function Swatch({ variable }: { variable: ColorName }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-5 w-8 border border-border-strong align-middle"
      style={{ backgroundColor: `hsl(var(--${variable}))` }}
    />
  );
}

function VarTable({ caption, rows, c, ground, on }: { caption: string; rows: VarRow[]; c: Record<ColorName, string>; ground: string; on?: ColorName }) {
  return (
    <Table caption={caption} density="compact">
      <THead>
        <Tr>
          <Th>Swatch</Th>
          <Th>Variable</Th>
          <Th>Role</Th>
          <Th>Hex</Th>
          <Th numeric>Contrast</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.variable}>
            <Td>
              <Swatch variable={row.variable} />
            </Td>
            <Td mono className="whitespace-nowrap">
              --{row.variable}
            </Td>
            <Td className="min-w-[12rem]">{row.role}</Td>
            <Td mono>{c[row.variable]}</Td>
            <Td numeric>
              {row.min === null ? (
                <span className="text-muted-foreground">none</span>
              ) : row.text ? (
                <Ratio fg={c[row.text]} bg={c[row.variable]} min={row.min} />
              ) : (
                <Ratio fg={c[row.variable]} bg={on ? c[on] : ground} min={row.min} />
              )}
            </Td>
          </Tr>
        ))}
      </TBody>
    </Table>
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
          Cobalt is the brand: the fill of the primary button, the colour of links, focus and selection. Text and
          headings are navy ink on white or blue-tinted grounds; one gold accent marks the single thing a view
          wants noticed, and the navy surface carries footers, hero bands and sign-in panels. Every colour is a
          flat fill: no gradients, no glow. Every hex value and contrast ratio below is computed from{" "}
          <InlineCode>packages/ui/tokens.json</InlineCode> at build time.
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
              note="A blue-tinted ramp. Contrast against the app ground (n1), then the minimum the role needs. Grounds and decorative rules have none."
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
              title="Brand"
              note="Fills are measured against their own text, text colours against the ground. The primary button is the brand fill."
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex h-control items-center rounded-[6px] bg-brand px-3 text-body font-medium text-brand-foreground">
                  Create project
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] bg-brand-hover px-3 text-body font-medium text-brand-foreground">
                  Hover
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] bg-brand-active px-3 text-body font-medium text-brand-foreground">
                  Pressed
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] border border-brand-border bg-brand-subtle px-3 text-body text-brand-text">
                  Brand tint
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] bg-brand-subtle-strong px-3 text-body text-foreground">
                  Selected
                </span>
              </div>
              <VarTable caption={`Brand colours, ${theme} theme`} rows={BRAND} c={c} ground={ground} />
            </Group>

            <Group title="Gold accent" note="One per view, always a flat fill with dark text (at least 7:1). Never a link, never a warning.">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex h-6 items-center rounded-[4px] bg-gold px-1.5 text-caption text-gold-foreground">
                  Most chosen
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] bg-gold px-3 text-body font-medium text-gold-foreground">
                  Upgrade
                </span>
                <span className="inline-flex h-control items-center rounded-[6px] border border-gold-border bg-gold-subtle px-3 text-body text-gold-text">
                  New
                </span>
              </div>
              <VarTable caption={`Gold colours, ${theme} theme`} rows={GOLD} c={c} ground={ground} />
            </Group>

            <Group title="Navy surface" note="For footers, hero bands and sign-in side panels. Text colours are measured against the navy surface.">
              <div className="flex flex-col gap-2 rounded-[8px] border border-surface-navy-border bg-surface-navy p-5 text-surface-navy-foreground">
                <p className="text-title-sm">Your backend, ready in a minute</p>
                <p className="text-body text-surface-navy-muted">Postgres, auth, storage and functions in one project.</p>
                <p className="text-body">
                  <a href="#colour" className="text-surface-navy-accent underline underline-offset-2">
                    Read the docs
                  </a>
                </p>
              </div>
              <VarTable caption={`Navy surface, ${theme} theme`} rows={NAVY} c={c} ground={ground} on="surface-navy" />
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

            <Group
              title="Chart series"
              note="Cobalt, teal, gold, violet, rose, slate, in this order: hues far apart for colour-blind readers. Every series at least 3:1 against the ground."
            >
              <div className="flex flex-col gap-1.5" aria-hidden="true">
                {CHARTS.map(({ n }, i) => (
                  <span key={n} className="block h-3" style={{ width: `${BARS[i]}%`, backgroundColor: `hsl(var(--chart-${n}))` }} />
                ))}
              </div>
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
