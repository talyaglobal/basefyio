import type { ReactNode } from "react";
import { DOT, TONE } from "./draw";

/*
 * Developer glyphs: the ways in (docs, API, SDK, CLI, MCP) and the ways to run it (self-hosting,
 * status, changelog).
 */

export const DEVELOPER_GLYPHS = {
  docs: (
    <>
      <path {...TONE} d="M12 7.5A2.5 2.5 0 0 0 9.5 5h-4a2 2 0 0 0-2 2v9a1.5 1.5 0 0 0 1.5 1.5h4.5A2.5 2.5 0 0 1 12 20z" />
      <path d="M12 7.5A2.5 2.5 0 0 0 9.5 5h-4a2 2 0 0 0-2 2v9a1.5 1.5 0 0 0 1.5 1.5h4.5A2.5 2.5 0 0 1 12 20" />
      <path d="M12 7.5A2.5 2.5 0 0 1 14.5 5h4a2 2 0 0 1 2 2v9a1.5 1.5 0 0 1-1.5 1.5h-4.5A2.5 2.5 0 0 0 12 20" />
      <path d="M12 7.5V20" />
    </>
  ),
  "rest-api": (
    <>
      <rect {...TONE} x="4" y="6" width="16" height="6" />
      <path d="M4 4.5v15M20 4.5v15" />
      <path d="M7.5 9h9M14 6.5 16.5 9 14 11.5M16.5 15h-9M10 12.5 7.5 15l2.5 2.5" />
    </>
  ),
  sdk: (
    <>
      <path {...TONE} d="M12 3.5l7.5 4-7.5 4-7.5-4z" />
      <path d="M12 3.5l7.5 4v9l-7.5 4-7.5-4v-9z" />
      <path d="M4.5 7.5l7.5 4 7.5-4M12 11.5v9" />
    </>
  ),
  cli: (
    <>
      <path {...TONE} d="M3.5 7A2.5 2.5 0 0 1 6 4.5h12A2.5 2.5 0 0 1 20.5 7v1h-17z" />
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 8h17" />
      <path d="M7.5 11.5 10 14l-2.5 2.5M12.5 16.5h4" />
    </>
  ),
  mcp: (
    <>
      <rect {...TONE} x="16" y="5.5" width="4.5" height="13" rx="1.5" />
      <rect x="16" y="5.5" width="4.5" height="13" rx="1.5" />
      <rect x="6.5" y="7.5" width="6" height="9" rx="1.5" />
      <path d="M3.5 12h3M12.5 10h3.5M12.5 14h3.5" />
    </>
  ),
  "self-hosting": (
    <>
      <rect {...TONE} x="3.5" y="4" width="17" height="7" rx="2.5" />
      <rect x="3.5" y="4" width="17" height="7" rx="2.5" />
      <rect x="3.5" y="13" width="17" height="7" rx="2.5" />
      <circle {...DOT} cx="7.25" cy="7.5" />
      <path d="M11.5 7.5h5.5M11.5 16.5h5.5M7.25 16.5h0" />
    </>
  ),
  status: (
    <>
      <circle {...TONE} cx="12" cy="12" r="7.5" />
      <path d="M3.5 12h4l2-4.5 4 9 2-4.5h5" />
    </>
  ),
  changelog: (
    <>
      <circle {...TONE} cx="7" cy="6.5" r="2.75" />
      <circle cx="7" cy="6.5" r="2.75" />
      <path d="M7 12.5a1.5 1.5 0 1 0 0 .01M7 18.5a1.5 1.5 0 1 0 0 .01" />
      <path d="M7 9.25v1.75M7 14v3" />
      <path d="M12.5 5.25h8M12.5 8h5M12.5 12.5h6M12.5 18.5h4" />
    </>
  ),
} satisfies Record<string, ReactNode>;
