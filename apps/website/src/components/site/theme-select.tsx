"use client";

import { useTheme } from "next-themes";
import { useEffect, useId, useState } from "react";
import { Select } from "@/ui/select";

const OPTIONS = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/**
 * The colour theme, in the footer: System (follows the device), Light or Dark. The stored
 * choice is only known in the browser, so the control shows "System" until it has mounted.
 */
export function ThemeSelect() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const id = useId();

  useEffect(() => setMounted(true), []);

  return (
    <span className="inline-flex items-center gap-2">
      <label htmlFor={id} className="text-body-sm text-muted-foreground">
        Theme
      </label>
      <Select
        id={id}
        size="sm"
        options={OPTIONS}
        value={mounted ? (theme ?? "system") : "system"}
        disabled={!mounted}
        onChange={(e) => setTheme(e.target.value)}
        className="w-28"
      />
    </span>
  );
}
