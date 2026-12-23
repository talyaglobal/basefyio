import { CircleAlert, TriangleAlert } from "lucide-react";
import type { Ref } from "react";
import { Link } from "@/ui/link";
import { cx } from "@/ui/cx";

const TONE = {
  danger: "border-danger-border bg-danger-subtle text-danger-text",
  warning: "border-warning-border bg-warning-subtle text-warning-text",
} as const;

/** The banner above the form for a failure that is not about one field. Announced when it appears. */
export function FormBanner({
  tone,
  title,
  children,
  back,
  ref,
}: {
  tone: "danger" | "warning";
  title: string;
  children: string;
  /** The words of a link back to the careers page; without them there is no link. */
  back?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const Icon = tone === "danger" ? CircleAlert : TriangleAlert;
  return (
    <div ref={ref} role="alert" tabIndex={-1} className={cx("flex gap-3 rounded-[10px] border p-4", TONE[tone])}>
      <Icon aria-hidden="true" size={20} strokeWidth={1.5} className="mt-px shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-body font-semibold">{title}</p>
        <p className="text-body">{children}</p>
        {back ? (
          <p className="text-body">
            <Link href="/careers" className="text-inherit">
              {back}
            </Link>
          </p>
        ) : null}
      </div>
    </div>
  );
}
