/** Which account a login signed in: the first source that has a non-empty address or name. */
export async function resolveAccount(
  accessToken: string,
  api: {
    getMe(): Promise<{ email?: string }>;
    getProfile(): Promise<{ email?: string }>;
  },
): Promise<string | null> {
  const claims = decodeJwtPayload(accessToken);
  const fromToken = text(claims.email);
  if (fromToken) return fromToken;

  for (const read of [() => api.getMe(), () => api.getProfile()]) {
    try {
      const email = text((await read())?.email);
      if (email) return email;
    } catch {
      // The login itself succeeded; a failed lookup only costs the name.
    }
  }
  return text(claims.preferred_username);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Decode a JWT payload without verifying the signature (verification is done server-side). */
function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const [, payload] = token.split('.');
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) ?? {};
  } catch {
    return {};
  }
}
