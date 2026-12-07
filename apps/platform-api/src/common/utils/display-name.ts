/**
 * A name part that is really an email address. Identity providers fill the
 * name claims with the address when the account has no name (#341); such a
 * value is not a name, and an old address kept there outlives an email change.
 */
export function looksLikeEmail(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.includes('@');
}

/** Returns "First Last" or falls back to the email local-part when no name is set */
export function getDisplayName(user: {
  firstName?: string | null;
  lastName?: string | null;
  email: string;
}): string {
  const full = [user.firstName, user.lastName]
    .filter((p) => p && !looksLikeEmail(p))
    .join(' ')
    .trim();
  return full || user.email.split('@')[0];
}

/**
 * First and last name from the OIDC claims of a social sign-in: given/family
 * name first, else the full name split at the first space. A claim that holds
 * an email address is dropped, so the name never carries an address (#341).
 */
export function nameFromOAuthClaims(
  givenName?: string | null,
  familyName?: string | null,
  fullName?: string | null,
): { firstName: string | null; lastName: string | null } {
  const clean = (v?: string | null) => {
    const t = (v ?? '').trim();
    return t && !looksLikeEmail(t) ? t : null;
  };
  const given = clean(givenName);
  const family = clean(familyName);
  if (given || family) return { firstName: given, lastName: family };
  const full = clean(fullName);
  if (full) {
    const parts = full.split(/\s+/);
    return { firstName: parts[0] || null, lastName: parts.length > 1 ? parts.slice(1).join(' ') : null };
  }
  return { firstName: null, lastName: null };
}
