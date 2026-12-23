/**
 * Which stage the product is in, for the one place that word appears: next
 * to the mark. Inlined at build time from NEXT_PUBLIC_RELEASE_STAGE (the
 * deploy workflow reads it from .env.production). Unset means ga: the
 * product is generally available and shows no badge. Only an explicit
 * `beta` brings the label back.
 */
export type ReleaseStage = "beta" | "ga";

/** On the share images, which are English by decision; the header has shell.beta. */
export const RELEASE_LABEL = "beta";

export function releaseStage(): ReleaseStage {
  const raw = (process.env.NEXT_PUBLIC_RELEASE_STAGE || "").trim().toLowerCase();
  return raw === "beta" ? "beta" : "ga";
}

export function isBeta(): boolean {
  return releaseStage() === "beta";
}
