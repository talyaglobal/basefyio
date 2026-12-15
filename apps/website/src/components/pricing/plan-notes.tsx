import { GraduationCap, Mail, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Glyph, type GlyphName } from "@/ui/glyph";

/** The icons the callers pass, mapped to the glyph that replaces them. */
const GLYPH_FOR_ICON = new Map<LucideIcon, GlyphName>([
  [Mail, "contact"],
  [GraduationCap, "learn"],
]);

/** The notes beside a plan table (scope of the limits, Enterprise, the education discount), each with a bare glyph. */
export function PlanNotes({
  items,
}: {
  items: Array<{ icon: LucideIcon; tone?: "brand" | "gold"; text: ReactNode }>;
}) {
  return (
    <ul className="flex flex-col gap-5">
      {items.map((item, i) => {
        const glyph = GLYPH_FOR_ICON.get(item.icon);
        const Icon = item.icon;
        return (
          <li key={i} className="flex gap-3">
            {glyph ? (
              <Glyph
                name={glyph}
                size={24}
                className="mt-0.5 text-brand-text"
              />
            ) : (
              <Icon
                aria-hidden="true"
                size={24}
                strokeWidth={1.5}
                className="mt-0.5 shrink-0 text-brand-text"
              />
            )}
            <p className="text-prose text-foreground">{item.text}</p>
          </li>
        );
      })}
    </ul>
  );
}
