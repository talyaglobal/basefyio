/**
 * The processors that appear in the platform code, the dashboard or the website. Each one was
 * checked against the source (the billing, auth, mail, AI and embedding modules, the sign-in
 * screens and the analytics components). Add a row only when the code calls the provider, or when
 * the provider carries or keeps the data without a call from the code (the network in front of a
 * host, the store that holds the backups), and change `SUBPROCESSORS_UPDATED` in the same edit.
 * The privacy policy (section 4) and the KVKK notice (section 5) name the same providers: change
 * them together.
 */
export const SUBPROCESSORS_UPDATED = "December 23, 2026";

export interface Subprocessor {
  name: string;
  purpose: string;
  data: string;
  /** When the provider is only involved if you use a feature or give a choice. */
  condition?: string;
}

export const SUBPROCESSORS: Subprocessor[] = [
  {
    name: "Stripe",
    purpose: "Card payments and subscription billing",
    data: "Name, e-mail address, billing details, payment card details (entered with Stripe, not stored by us), invoices",
  },
  {
    name: "PayPal",
    purpose: "Payments made with PayPal",
    data: "Name, e-mail address, order and payment details",
    condition: "Only if you pay with PayPal",
  },
  {
    name: "payfyio",
    purpose: "Payment processing for local payment methods",
    data: "Order and payment details, amount and currency, payment status",
    condition: "Only if you pay through a payment method it provides",
  },
  {
    name: "Cloudflare (Turnstile)",
    purpose: "Human verification on the sign-up form",
    data: "IP address and browser signals sent with the challenge",
  },
  {
    name: "Cloudflare (network)",
    purpose: "Carries and protects the requests to the website and the dashboard",
    data: "IP address, browser information and the content of requests and answers while they pass through, on basefyio.com, docs.basefyio.com, status.basefyio.com and app.basefyio.com",
  },
  {
    name: "Google (Sign in with Google)",
    purpose: "Signing in or signing up with a Google account",
    data: "Name, e-mail address and profile information Google shares with the sign-in",
    condition: "Only if you choose Google sign-in",
  },
  {
    name: "GitHub (Sign in with GitHub)",
    purpose: "Signing in or signing up with a GitHub account",
    data: "Name, e-mail address and profile information GitHub shares with the sign-in",
    condition: "Only if you choose GitHub sign-in",
  },
  {
    name: "tsmartSend",
    purpose: "Transactional e-mail: verification codes, invoices, account and security notices",
    data: "E-mail address, name, message content",
  },
  {
    name: "Hetzner",
    purpose: "Server hosting for the platform and its projects",
    data: "All data the Service stores, in the region the project runs in",
  },
  {
    name: "Cloudflare (R2 storage)",
    purpose: "Keeps backups of the platform's databases outside the hosting cluster",
    data: "Backup copies of the PostgreSQL databases: account and sign-in data and the contents of project databases",
  },
  {
    name: "Anthropic",
    purpose: "AI model provider for AI features",
    data: "The content you send to an AI feature",
    condition: "Only if you use an AI feature that runs on this provider",
  },
  {
    name: "OpenAI",
    purpose: "AI model and embedding provider for AI features",
    data: "The content you send to an AI feature",
    condition: "Only if you use an AI feature that runs on this provider",
  },
  {
    name: "Google (Gemini)",
    purpose: "AI embedding provider for AI features",
    data: "The content you send to an AI feature",
    condition: "Only if you use an AI feature that runs on this provider",
  },
  {
    name: "Google Analytics",
    purpose: "Website analytics",
    data: "Cookie identifier, pages visited, device and browser information, approximate location",
    condition: "Only after you accept analytics where a yes is required, and never with Global Privacy Control on",
  },
  {
    name: "DataFast",
    purpose: "Website analytics",
    data: "Cookie identifier, pages visited, device and browser information",
    condition: "Only after you accept analytics where a yes is required, and never with Global Privacy Control on",
  },
];
