import type { ReactNode } from "react";
import { Badge } from "@/ui/badge";
import { cx } from "@/ui/cx";
import type { ServiceState } from "@/ui/status-pill";
import type { ShellStatus } from "./shell-data";

/** The gold label beside Careers (shell.hiring), shown only when at least one posting is published. */
export function HiringBadge({ children }: { children: ReactNode }) {
  return (
    <Badge tone="gold" shape="pill">
      {children}
    </Badge>
  );
}

const DOT: Record<ServiceState, string> = {
  operational: "text-success-text",
  degraded: "text-warning-text",
  outage: "text-danger-text",
  maintenance: "text-brand-text",
  unknown: "text-faint",
};

/** A small live dot beside "Status", with the state as text for screen readers. */
export function StatusDot({ status, className }: { status: ShellStatus; className?: string }) {
  return (
    <span className={cx("inline-flex items-center", className)} title={status.label}>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 8 8" width="8" height="8" className={DOT[status.state]}>
        <circle cx="4" cy="4" r="4" fill="currentColor" />
      </svg>
      <span className="sr-only">{status.label}</span>
    </span>
  );
}
