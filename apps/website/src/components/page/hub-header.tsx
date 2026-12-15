import type { ReactNode } from "react";
import { ProductShot } from "@/components/home/product-shot";
import type { ShotName } from "@/lib/shots";
import { Stage } from "@/ui/stage";
import { Window } from "@/ui/window";

/**
 * The header of an index page (compare, use cases, integrations, guides, learn, blog): the title
 * and lead on the cobalt stage and, beside them, a window with a real dashboard capture, cropped by
 * the stage's edge. Without `shot` the stage carries the text alone. Replaces the plain PageHeader
 * on the six hubs; the h1 keeps the site-h1 size.
 */
export function HubHeader({
  title,
  lead,
  shot,
  windowTitle,
  shotAlt,
}: {
  title: ReactNode;
  lead: ReactNode;
  shot?: ShotName;
  windowTitle?: string;
  shotAlt?: string;
}) {
  return (
    <header className="mb-12 md:mb-16">
      <Stage>
        <div className={shot ? "grid grid-cols-1 lg:grid-cols-12 lg:items-stretch" : undefined}>
          <div className={shot ? "px-6 pb-8 pt-10 sm:px-10 md:pt-14 lg:col-span-6 lg:py-14 lg:pl-12 lg:pr-4" : "px-6 py-10 sm:px-10 md:py-14 lg:px-12"}>
            <h1 className="max-w-[40rem] text-balance font-display text-doc-h1 font-semibold text-stage-foreground md:text-site-h1">
              {title}
            </h1>
            <p className="mt-5 max-w-[34rem] text-prose-lg text-stage-muted md:text-lead">{lead}</p>
          </div>
          {shot ? (
            <div className="relative h-48 lg:col-span-6 lg:h-auto lg:min-h-[20rem]" aria-hidden={shotAlt ? undefined : true}>
              <Window
                title={windowTitle}
                className="absolute inset-x-5 top-0 sm:inset-x-10 lg:left-6 lg:right-12 lg:top-12"
                bodyClassName="max-h-[28rem] overflow-hidden"
              >
                <ProductShot name={shot} alt={shotAlt ?? ""} />
              </Window>
            </div>
          ) : null}
        </div>
      </Stage>
    </header>
  );
}
