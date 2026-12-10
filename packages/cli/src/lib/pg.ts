import { Pool, type PoolConfig } from 'pg';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Connection settings for the project's DATABASE_URL with libpq's meaning of `sslmode`.
 *
 * basefyio's pooler only accepts encrypted connections, and a URL without `sslmode` made the
 * driver connect in plain text ("SSL required"). Like libpq: no `sslmode` or `prefer` tries
 * TLS first, `require` insists on it; neither verifies the certificate. `disable`,
 * `verify-ca` and `verify-full` are left to the driver, so a user who asks for verification
 * gets it.
 */
export function connectionAttempts(connectionString: string): PoolConfig[] {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return [{ connectionString }];
  }
  const mode = url.searchParams.get('sslmode');
  if (mode && mode !== 'prefer' && mode !== 'require') return [{ connectionString }];
  if (!mode && (LOCAL_HOSTS.has(url.hostname) || url.searchParams.has('ssl'))) {
    return [{ connectionString }];
  }
  url.searchParams.delete('sslmode');
  const plain = url.toString();
  const tls: PoolConfig = { connectionString: plain, ssl: { rejectUnauthorized: false } };
  return mode === 'require' ? [tls] : [tls, { connectionString: plain }];
}

/** A pool whose settings were proven by one connection. */
export async function createPool(connectionString: string): Promise<Pool> {
  const attempts = connectionAttempts(connectionString);
  for (let i = 0; ; i += 1) {
    const pool = new Pool(attempts[i]);
    if (i === attempts.length - 1) return pool;
    try {
      (await pool.connect()).release();
      return pool;
    } catch (err: any) {
      await pool.end().catch(() => undefined);
      // Only a server without TLS moves on to plain text; every other failure is reported.
      if (!/does not support SSL/i.test(err?.message ?? '')) throw err;
    }
  }
}
