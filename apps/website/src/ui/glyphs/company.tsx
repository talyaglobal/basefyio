import type { ReactNode } from "react";
import { TONE, arc } from "./draw";

/*
 * Resource and company glyphs: compare, use cases, integrations, guides, learn, pricing, about,
 * blog, careers, contact.
 */

export const COMPANY_GLYPHS = {
  compare: (
    <>
      <rect {...TONE} x="3.5" y="4.5" width="7.5" height="15" rx="1.5" />
      <rect x="3.5" y="4.5" width="7.5" height="15" rx="1.5" />
      <rect x="13" y="4.5" width="7.5" height="15" rx="1.5" />
      <path d="M3.5 9h7.5M13 9h7.5M6 12.5h2.5M15.5 12.5h2.5" />
    </>
  ),
  "use-cases": (
    <>
      <rect {...TONE} x="3.5" y="3.5" width="9" height="9" rx="2.5" />
      <rect x="3.5" y="3.5" width="9" height="9" rx="2.5" />
      <rect x="14.5" y="3.5" width="6" height="9" rx="1.5" />
      <rect x="3.5" y="14.5" width="6" height="6" rx="1.5" />
      <rect x="11.5" y="14.5" width="9" height="6" rx="1.5" />
    </>
  ),
  integrations: (
    <>
      <path {...TONE} d="M9.5 12A2.5 2.5 0 0 1 12 9.5h2.5V12a2.5 2.5 0 0 1-2.5 2.5H9.5z" />
      <rect x="3.5" y="3.5" width="11" height="11" rx="2.5" />
      <rect x="9.5" y="9.5" width="11" height="11" rx="2.5" />
    </>
  ),
  guides: (
    <>
      <circle {...TONE} cx="6.5" cy="17.5" r="3" />
      <circle cx="6.5" cy="17.5" r="3" />
      <circle cx="17.5" cy="5.75" r="2.25" />
      <path d="M6.5 14.5v-1.5A2.5 2.5 0 0 1 9 10.5h6A2.5 2.5 0 0 0 17.5 8" />
    </>
  ),
  learn: (
    <>
      <path {...TONE} d="M13.5 3.5h4v7l-2-1.5-2 1.5z" />
      <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" />
      <path d="M13.5 3.5v7l2-1.5 2 1.5v-7" />
      <path d="M8 14h8M8 17h5" />
    </>
  ),
  pricing: (
    <>
      <circle {...TONE} cx="15" cy="15" r="5.5" />
      <circle cx="15" cy="15" r="5.5" />
      <circle cx="15" cy="15" r="2.75" />
      <path d={`${arc(12, 12, 5.5, 136, 314)}${arc(9, 9, 5.5, 136, 314)}`} />
    </>
  ),
  about: (
    <>
      <path {...TONE} d="M7 4.5h11l-2.5 3.5 2.5 3.5H7z" />
      <path d="M7 4.5h11l-2.5 3.5 2.5 3.5H7" />
      <path d="M7 4v15.5M3.5 19.5h17" />
    </>
  ),
  blog: (
    <>
      <rect {...TONE} x="7.5" y="6.5" width="9" height="3.5" rx="1.5" />
      <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" />
      <path d="M7.5 13h9M7.5 15.5h9M7.5 18h5" />
    </>
  ),
  careers: (
    <>
      <path {...TONE} d="M3.5 10A2.5 2.5 0 0 1 6 7.5h12a2.5 2.5 0 0 1 2.5 2.5v2.5h-17z" />
      <rect x="3.5" y="7.5" width="17" height="12" rx="2.5" />
      <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5" />
      <path d="M3.5 12.5h17M12 11.5v2" />
    </>
  ),
  contact: (
    <>
      <path {...TONE} d="M6 5.5h12a2.5 2.5 0 0 1 2.3 1.5L12 13 3.7 7A2.5 2.5 0 0 1 6 5.5z" />
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
      <path d="M4 7.25l8 5.75 8-5.75" />
    </>
  ),
} satisfies Record<string, ReactNode>;
