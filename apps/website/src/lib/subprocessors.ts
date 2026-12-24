/**
 * The processors that appear in the platform code, the dashboard or the website. Each one was
 * checked against the source (the billing, auth, mail, AI and embedding modules, the sign-in
 * screens and the analytics components). Add a row only when the code calls the provider, or when
 * the provider carries or keeps the data without a call from the code (the network in front of a
 * host, the store that holds the backups), and change `SUBPROCESSORS_UPDATED` in the same edit. The words of a row are in messages/en/legal.json,
 * `subprocessors.providers`: what it does, what it receives and when, if it is only involved sometimes.
 * The privacy policy (section 4) and the KVKK notice (section 5) name the same providers: change
 * them together.
 */
export const SUBPROCESSORS_UPDATED = "2026-12-23";

export const SUBPROCESSORS = [
  "stripe",
  "paypal",
  "payfyio",
  "turnstile",
  "cloudflareNetwork",
  "googleSignIn",
  "githubSignIn",
  "tsmartSend",
  "hetzner",
  "cloudflareR2",
  "anthropic",
  "openai",
  "gemini",
  "googleAnalytics",
  "datafast",
] as const;
