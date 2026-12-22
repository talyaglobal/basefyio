import type { ReactNode } from "react";
import { DOT, TONE, arc, edge, head, polar } from "./draw";

/*
 * Platform glyphs: the parts of one project (menus "Platform" and "Build more", the capability cells).
 */

// Vectors: the query node (larger, toned) and its two nearest neighbours, joined into a triangle.
const Q: [number, number, number] = [7.25, 16.25, 3.25];
const NA: [number, number, number] = [12.5, 6.25, 2];
const NB: [number, number, number] = [18, 15.75, 2];

// Realtime: a live dot on the left emitting two arcs to the right.
const RT = [6.5, 12] as const;
const RT_SPAN = 45;

// Backups: an arrow turning anticlockwise around a clock face.
const BK = 8.25;
const BK_HEAD = polar(12, 12, BK, 205);

export const PLATFORM_GLYPHS = {
  database: (
    <>
      <path {...TONE} d="M3.5 7A2.5 2.5 0 0 1 6 4.5h12A2.5 2.5 0 0 1 20.5 7v2.5h-17z" />
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10" />
    </>
  ),
  auth: (
    <>
      <circle {...TONE} cx="8.75" cy="12" r="5.5" />
      <circle cx="8.75" cy="12" r="5.5" />
      <circle cx="8.75" cy="12" r="1.75" />
      <path d="M14.25 12h6.25v4M17.25 12v3" />
    </>
  ),
  storage: (
    <>
      <path {...TONE} d="M3.5 6A2.5 2.5 0 0 1 6 3.5h5A2.5 2.5 0 0 1 13.5 6v1H8v6.5H6A2.5 2.5 0 0 1 3.5 11z" />
      <path d="M7.5 13.5H6A2.5 2.5 0 0 1 3.5 11V6A2.5 2.5 0 0 1 6 3.5h5A2.5 2.5 0 0 1 13.5 6v.5" />
      <path d="M9.5 11A2.5 2.5 0 0 1 12 8.5h3.5l3.5 3.5V18a2.5 2.5 0 0 1-2.5 2.5H12A2.5 2.5 0 0 1 9.5 18z" />
      <path d="M15.5 8.5V11a1 1 0 0 0 1 1H19" />
      <circle cx="6.75" cy="6.75" r="1" />
    </>
  ),
  realtime: (
    <>
      <path
        {...TONE}
        d={`M${RT[0]} ${RT[1]}L${polar(RT[0], RT[1], 6, -RT_SPAN).join(" ")}A6 6 0 0 1 ${polar(RT[0], RT[1], 6, RT_SPAN).join(" ")}Z`}
      />
      <circle {...DOT} cx={RT[0]} cy={RT[1]} />
      <path d={`${arc(RT[0], RT[1], 6, -RT_SPAN, RT_SPAN)}${arc(RT[0], RT[1], 11.5, -RT_SPAN, RT_SPAN)}`} />
    </>
  ),
  functions: (
    <>
      <circle {...TONE} cx="12" cy="12" r="8.5" />
      <path d="M8.5 6.5 4 12l4.5 5.5M15.5 6.5 20 12l-4.5 5.5M13.5 8.5l-3 7" />
    </>
  ),
  documents: (
    <>
      <rect {...TONE} x="9" y="7.5" width="6.5" height="3.5" rx="1.5" />
      <path d="M7 4.5h-.5a2 2 0 0 0-2 2v3a2.5 2.5 0 0 1-1 2 2.5 2.5 0 0 1 1 2v3a2 2 0 0 0 2 2H7M17 4.5h.5a2 2 0 0 1 2 2v3a2.5 2.5 0 0 0 1 2 2.5 2.5 0 0 0-1 2v3a2 2 0 0 1-2 2H17" />
      <path d="M10.25 9.25h4M10.25 13h3.5M10.25 16.5h2" />
    </>
  ),
  vectors: (
    <>
      <circle {...TONE} cx={Q[0]} cy={Q[1]} r={Q[2]} />
      <circle cx={Q[0]} cy={Q[1]} r={Q[2]} />
      <path d={`M${NA[0] - 2} ${NA[1]}a2 2 0 1 0 4 0a2 2 0 1 0-4 0M${NB[0] - 2} ${NB[1]}a2 2 0 1 0 4 0a2 2 0 1 0-4 0`} />
      <path d={`${edge(Q, NA, 1)}${edge(Q, NB, 1)}${edge(NA, NB, 1)}`} />
    </>
  ),
  flows: (
    <>
      <rect {...TONE} x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5" />
      <circle cx="17.5" cy="17.25" r="3" />
      <path d="M6.75 10v5a2.25 2.25 0 0 0 2.25 2.25h4.25M11 15l2.25 2.25L11 19.5" />
    </>
  ),
  backups: (
    <>
      <circle {...TONE} cx="12" cy="12" r="4.75" />
      <circle cx="12" cy="12" r="4.75" />
      <path d={arc(12, 12, BK, 205, 160)} />
      <path d={head(BK_HEAD, 205 - 90, 2.5)} />
      <path d="M12 9.75V12l1.5 1" />
    </>
  ),
} satisfies Record<string, ReactNode>;
