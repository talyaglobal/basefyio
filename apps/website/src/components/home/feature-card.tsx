import type { LucideIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cx } from "@/ui/cx";
import { Heading } from "@/ui/heading";
import { IconTile } from "@/ui/icon-tile";
import { Link } from "@/ui/link";

export interface FeatureCardProps {
  title: string;
  icon: LucideIcon;
  /** One factual sentence (the capability table's "What it does"). */
  text: string;
  docsHref: string;
  art: ComponentType<{ className?: string }>;
  /** "tint" cards sit on the brand tint; "plain" ones on the page ground with a hairline. */
  tone?: "tint" | "plain";
  /** Two columns wide from lg up: text on the left, a larger illustration on the right. */
  wide?: boolean;
  /** A short list under the sentence (wide cards only). */
  points?: ReactNode[];
}

/**
 * One capability: icon tile and name, one sentence, a docs link, and a line-art explainer. Flat:
 * an 8px corner, a hairline or a tint, no shadow, no hover lift.
 */
export function FeatureCard({ title, icon, text, docsHref, art: Art, tone = "plain", wide = false, points }: FeatureCardProps) {
  return (
    <li
      className={cx(
        "flex min-w-0 flex-col overflow-hidden rounded-[8px] border",
        tone === "tint" ? "border-brand-border bg-brand-subtle" : "border-border bg-background",
        wide && "lg:col-span-2 lg:grid lg:grid-cols-2",
      )}
    >
      <div className="flex flex-col gap-3 p-6 md:p-7">
        <div className="flex items-center gap-3">
          <IconTile icon={icon} tone={tone === "tint" ? "paper" : "brand"} />
          <Heading level={3} size="title">
            {title}
          </Heading>
        </div>
        <p className="text-prose text-muted-foreground">{text}</p>
        {points && points.length > 0 ? (
          <ul className="flex flex-col gap-1.5 pt-1 text-body text-foreground">
            {points.map((p, i) => (
              <li key={i} className="flex gap-2">
                <span aria-hidden="true" className="mt-[7px] size-1.5 shrink-0 rounded-[2px] bg-gold" />
                <span>{p}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="pt-1 text-body">
          <Link href={docsHref}>{title} docs</Link>
        </p>
      </div>
      <div className={cx("mt-auto px-6 pb-6 md:px-7", wide && "lg:mt-0 lg:flex lg:items-center lg:p-7")}>
        <Art className={cx("mx-auto max-w-[13rem] sm:max-w-[17rem]", wide && "lg:max-w-[22rem]")} />
      </div>
    </li>
  );
}
