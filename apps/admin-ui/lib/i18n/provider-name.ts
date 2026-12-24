/** The name a sign-in service is known by; these are brand names and are the same in every language. */
const NAMES: Record<string, string> = { google: 'Google', github: 'GitHub' };

export function providerName(id: string): string {
  return NAMES[id.toLowerCase()] ?? id;
}
