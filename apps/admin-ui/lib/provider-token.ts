/**
 * The header that carries a pasted GitHub or Vercel token. A header takes printable ASCII only, and so do these tokens:
 * anything else is a paste mistake, and fetch would report it as a network error.
 */
export function providerTokenHeader(token: string): Record<string, string> {
  const value = token.trim();
  if (!/^[\x21-\x7e]+$/.test(value)) throw new Error('This does not look like an access token. Copy it again and paste only the token.');
  return { 'x-provider-token': value };
}
