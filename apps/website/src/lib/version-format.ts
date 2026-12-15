/**
 * One written form of a release number on the whole site: three two-digit parts, as the release
 * tags and changelog use them ("5.7.14" and "v05.07.14" both give "05.07.14"). Anything that is
 * not a number of three parts is returned without its leading "v".
 */
export function padVersion(raw: string | undefined | null): string {
  const v = (raw ?? "").trim().replace(/^v/i, "");
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return v;
  return [m[1], m[2], m[3]].map((p) => p.padStart(2, "0")).join(".");
}
