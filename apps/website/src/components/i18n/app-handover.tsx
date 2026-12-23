"use client";

import { useEffect } from "react";
import { onLinkClick } from "@/lib/i18n/app-handover";

/**
 * One listener for every link to the dashboard, also those inside rendered Markdown. `click` covers the plain
 * click, a new tab with Ctrl or Cmd, and the keyboard; `auxclick` the middle button. The browser's own menu
 * ("Open in new tab") tells the page nothing. The root layout renders it only while several languages are on.
 */
export function AppHandover({ appUrl }: { appUrl: string }) {
  useEffect(() => {
    const onClick = (event: MouseEvent) => onLinkClick(event, appUrl);
    // Capturing: a component that stops the event cannot hide the click.
    document.addEventListener("click", onClick, true);
    document.addEventListener("auxclick", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("auxclick", onClick, true);
    };
  }, [appUrl]);
  return null;
}
