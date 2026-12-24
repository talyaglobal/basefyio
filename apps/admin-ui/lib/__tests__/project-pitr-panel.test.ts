import { createElement as h } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installTinyDom, mount, textOf } from './support/tiny-dom';
import backups from '../../messages/en/backups.json';
import errors from '../../messages/en/errors.json';

installTinyDom();

const world = vi.hoisted(() => ({ window: {} as object }));
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock('@/lib/api', () => ({
  api: { projects: new Proxy({}, { get: (_t, call: string) => async () => (call === 'getRecoveryWindow' ? world.window : null) }) },
}));

let open: Awaited<ReturnType<typeof mount>> | undefined;
async function panel(window: object) {
  world.window = { earliest: null, latest: null, continuousFrom: null, baseBackupCount: 0, walSegmentCount: 0, retentionDays: 7, ...window };
  const { ProjectPitrPanel } = await import('@/components/project-pitr-panel');
  open = await mount(
    h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: { backups, errors } as never, children: h(ProjectPitrPanel, { projectId: 'p1' }) }),
  );
  return textOf(open.container);
}
afterEach(() => open?.unmount());

describe('point-in-time recovery on the Backup page', () => {
  it('promises nothing where the platform does not offer it, and points to the nightly backups', async () => {
    const text = await panel({ mode: 'unavailable', exactRecovery: false });
    expect(text).toContain(backups.pitr.unavailable);
    expect(text).not.toContain(backups.pitr.intro);
  });

  it('says what it does where it is offered', async () => {
    expect(await panel({ mode: 'cluster' })).toContain(backups.pitr.intro);
  });
});
