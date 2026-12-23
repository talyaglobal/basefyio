export type MobilePlatform = 'ios' | 'android';
export const MOBILE_PLATFORMS: MobilePlatform[] = ['ios', 'android'];

/** Every request under /api/mobile/v1 names the app that sends it, e.g. `ios/1.0.0 (12)`. */
export const MOBILE_CLIENT_HEADER = 'X-Basefyio-Client';

export interface MobileClient {
  platform: MobilePlatform;
  version: string;
  build: number;
}

const CLIENT_RE = /^(ios|android)\/(\d{1,4}\.\d{1,4}\.\d{1,4}) \((\d{1,9})\)$/;
/** An app version as both stores take it: three plain numbers. */
export const APP_VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export function parseMobileClient(raw: unknown): MobileClient | null {
  const m = typeof raw === 'string' ? CLIENT_RE.exec(raw.trim()) : null;
  return m ? { platform: m[1] as MobilePlatform, version: m[2], build: Number(m[3]) } : null;
}

/** Negative when `a` is older than `b`, 0 when equal. Compared number by number, not as text. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
