import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { IconTile } from "@/ui/icon-tile";

/** The notes beside a plan table (scope of the limits, Enterprise, the education discount), each with its icon tile. */
export function PlanNotes({ items }: { items: Array<{ icon: LucideIcon; tone?: "brand" | "gold"; text: ReactNode }> }) {
  return (
    <ul className="flex flex-col gap-5">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3">
          <IconTile icon={item.icon} tone={item.tone ?? "brand"} />
          <p className="pt-1 text-prose text-foreground">{item.text}</p>
        </li>
      ))}
    </ul>
  );
}
