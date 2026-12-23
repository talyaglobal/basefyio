/**
 * Which stage the product is in. Read from RELEASE_STAGE; unset means ga,
 * so e-mails and invoices carry no badge. Only an explicit `beta` brings
 * the label back. `GET /api/health` publishes it so the CLI and the
 * dashboard can agree with the API.
 */
export type ReleaseStage = 'beta' | 'ga';

export const RELEASE_LABEL = 'beta';

export function releaseStage(): ReleaseStage {
  const raw = (process.env.RELEASE_STAGE || '').trim().toLowerCase();
  return raw === 'beta' ? 'beta' : 'ga';
}

export function isBeta(): boolean {
  return releaseStage() === 'beta';
}
