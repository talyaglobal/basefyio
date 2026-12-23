"use client";

import { useTheme } from "next-themes";
import { useEffect, useId, useState } from "react";
import { Select } from "@/ui/select";

/** In the reader's language (shell.theme): the control's label and its three choices. */
export type ThemeSelectText = Record<"label" | "system" | "light" | "dark", string>;

/**
 * The colour theme, in the footer: System (follows the device), Light or Dark. The stored
 * choice is only known in the browser, so the control shows "System" until it has mounted.
 */
export function ThemeSelect({ text }: { text: ThemeSelectText }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const id = useId();

  useEffect(() => setMounted(true), []);

  return (
    <span className="inline-flex items-center gap-2">
      <label htmlFor={id} className="text-body-sm text-muted-foreground">
        {text.label}
      </label>
      <Select
        id={id}
        size="sm"
        options={(["system", "light", "dark"] as const).map((value) => ({ value, label: text[value] }))}
        value={mounted ? (theme ?? "system") : "system"}
        disabled={!mounted}
        onChange={(e) => setTheme(e.target.value)}
        className="min-w-28"
      />
    </span>
  );
}
