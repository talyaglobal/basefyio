import { Glyph, GLYPH_NAMES, GithubMark, type GlyphName } from "@/ui/glyph";
import { Heading } from "@/ui/heading";
import { Stage } from "@/ui/stage";
import { WideSpecimen } from "../_components/theme-stack";

const GROUPS: Array<{ title: string; names: GlyphName[] }> = [
  { title: "Platform", names: ["database", "auth", "storage", "realtime", "functions", "documents", "vectors", "flows", "backups"] },
  { title: "Developers", names: ["docs", "rest-api", "sdk", "cli", "mcp", "self-hosting", "status", "changelog"] },
  {
    title: "Resources and company",
    names: ["compare", "use-cases", "integrations", "guides", "learn", "pricing", "about", "blog", "careers", "contact"],
  },
];

// Every glyph is in exactly one group (a new glyph without a group fails the build of this page).
const grouped = new Set(GROUPS.flatMap((g) => g.names));
for (const name of GLYPH_NAMES) if (!grouped.has(name)) throw new Error(`glyph "${name}" is missing from the /design sheet`);

const MENU: Array<{ glyph: GlyphName; title: string; text: string }> = [
  { glyph: "database", title: "Database", text: "A SQL database for every project" },
  { glyph: "auth", title: "Auth", text: "Sign-in with e-mail, codes and providers" },
  { glyph: "storage", title: "Storage", text: "Buckets, signed URLs and image transforms" },
  { glyph: "realtime", title: "Realtime", text: "Row changes and presence, as they happen" },
];

function Cell({ name }: { name: GlyphName }) {
  return (
    <div className="flex flex-col gap-5 bg-background p-4" data-glyph-cell={name}>
      <Glyph name={name} size={48} className="text-brand-text" />
      <div className="flex items-end gap-4 text-brand-text">
        <Glyph name={name} size={24} />
        <Glyph name={name} size={20} />
        <Glyph name={name} size={16} />
      </div>
      <code className="text-caption text-muted-foreground">{name}</code>
    </div>
  );
}

export function GlyphsSection() {
  return (
    <WideSpecimen
      id="glyphs"
      title="Glyphs"
      intro={
        <p>
          Twenty-six two-tone glyphs drawn for basefyio&apos;s own objects, used wherever an icon carries meaning (menus,
          capability cells, careers). A 24px grid, 1.5px round strokes in the current colour, one tone shape at 18% that
          marks the subject, at most one solid dot for a live thing. Never in a tile. Stock icons stay for chrome only
          (chevron, close, copy, check, external). Each glyph is shown at 48, 24, 20 and 16px.
        </p>
      }
    >
      {() => (
        <>
          {GROUPS.map((group) => (
            <div key={group.title} className="flex flex-col gap-3">
              <Heading level={3} size="title-sm">
                {group.title}
              </Heading>
              <div className="grid grid-cols-2 gap-px border border-border bg-border sm:grid-cols-4 lg:grid-cols-8">
                {group.names.map((name) => (
                  <Cell key={name} name={name} />
                ))}
                {group.names.length % 8 ? (
                  <div className="hidden bg-background lg:block" style={{ gridColumn: `span ${8 - (group.names.length % 8)}` }} />
                ) : null}
              </div>
            </div>
          ))}

          <div className="flex flex-col gap-3">
            <Heading level={3} size="title-sm">
              On the stage
            </Heading>
            <Stage className="flex flex-col gap-6 p-8">
              {[24, 16].map((size) => (
                <div key={size} className="flex flex-wrap items-center gap-x-5 gap-y-4 text-stage-foreground">
                  {GLYPH_NAMES.map((name) => (
                    <Glyph key={name} name={name} size={size} title={size === 24 ? name : undefined} />
                  ))}
                </div>
              ))}
            </Stage>
          </div>

          <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
            <div className="flex flex-col gap-3">
              <Heading level={3} size="title-sm">
                In a menu
              </Heading>
              <ul className="flex max-w-[26rem] flex-col">
                {MENU.map((item) => (
                  <li key={item.glyph} className="flex items-start gap-3 rounded-[8px] p-2.5 hover:bg-hover">
                    <Glyph name={item.glyph} size={24} className="text-brand-text" />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-body font-medium text-foreground">{item.title}</span>
                      <span className="text-body-sm text-muted-foreground">{item.text}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-col gap-3">
              <Heading level={3} size="title-sm">
                GitHub mark
              </Heading>
              <p className="max-w-[32rem] text-body-sm text-muted-foreground">
                GitHub keeps its own mark, one solid path, unchanged. It is not part of the family and never takes a tone.
              </p>
              <div className="flex items-end gap-5 text-foreground">
                <GithubMark size={32} />
                <GithubMark size={24} />
                <GithubMark size={20} />
                <GithubMark size={16} />
              </div>
            </div>
          </div>
        </>
      )}
    </WideSpecimen>
  );
}
