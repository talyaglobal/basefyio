import type { ReactNode } from "react";

export type Theme = "light" | "dark";

/**
 * Renders the same content twice, once in each theme, side by side from lg up and stacked
 * below. The content is a function of the theme so ids stay unique and colour values shown as
 * text (hex, contrast) can be read for the right theme.
 */
export function ThemePair({ children }: { children: (theme: Theme) => ReactNode }) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2">
      {(["light", "dark"] as const).map((theme) => (
        <div
          key={theme}
          data-theme={theme}
          className="bf-scope min-w-0 border border-border bg-background p-5 text-foreground md:p-8 lg:[&+&]:border-l-0 max-lg:[&+&]:border-t-0"
        >
          <p className="mb-6 text-body-sm text-muted-foreground">{theme === "light" ? "Light theme" : "Dark theme"}</p>
          <div className="flex flex-col gap-8">{children(theme)}</div>
        </div>
      ))}
    </div>
  );
}
