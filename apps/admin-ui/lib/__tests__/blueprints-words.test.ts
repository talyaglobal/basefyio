import { createElement as h, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { installTinyDom, mount, press, textOf } from './support/tiny-dom';
import de from '../../messages/de/blueprints.json';
import common from '../../messages/de/common.json';
import errors from '../../messages/de/errors.json';

installTinyDom();

/** What the API calls DRAFT, "destructive" or "orders" is a word of the interface on screen. */
const change = (safety: string) => ({ kind: 'drop_table', table: 'a', detail: `step ${safety}`, safety });
const summary = (id: string, status: string, domain: string | null) =>
  ({ id, name: `bp ${id}`, status, domain, projectId: 'p1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
const world = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {}, warning: () => {} } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => h('a', { href }, children) }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }));
vi.mock('@/components/ui/combobox', () => ({ Combobox: () => null }));
vi.mock('@/lib/api', () => ({
  api: {
    projects: { list: async () => [] },
    blueprints: {
      list: async () => world.list,
      get: async () => ({ ...summary('b1', 'GENERATED', 'orders'), dataModel: { tables: [], relations: [], warnings: [] } }),
    },
    migrations: { plan: async () => ({ id: 'm1', plan: { changes: ['safe', 'review', 'destructive', 'unheard-of'].map(change) } }) },
  },
}));

const show = (node: ReactNode) => mount(h(NextIntlClientProvider, { locale: 'de', messages: { blueprints: de, common, errors }, timeZone: 'UTC', children: node }));

it('lists each blueprint with its state and subject in words', async () => {
  const { Blueprints } = await import('../../components/blueprints');
  world.list = [summary('b1', 'DRAFT', null), summary('b2', 'FAILED', 'generic'), summary('b3', 'GENERATED', 'hr'), summary('b4', 'ARCHIVED', 'sports')];
  const { container } = await show(h(Blueprints, { teamId: 't1' }));
  const rows = container.all('button').map(textOf).filter((row) => row.includes('bp b'));
  expect(rows[0]).toMatch(new RegExp(`${de.genericDomain}.*${de.status.DRAFT}$`));
  expect(rows[1]).toMatch(new RegExp(`${de.genericDomain}.*${de.status.FAILED}$`));
  expect(rows[2]).toMatch(new RegExp(`${de.domain.hr}.*${de.status.GENERATED}$`));
  // A value only a newer API knows stays as it is sent.
  expect(rows[3]).toMatch(/sports.*ARCHIVED$/);
});

it('says how safe each step of a migration is in words', async () => {
  const { BlueprintDetailView } = await import('../../components/blueprints');
  const { container } = await show(h(BlueprintDetailView, { id: 'b1', teamId: 't1', onBack: () => {} }));
  expect(textOf(container)).toContain(`${de.status.GENERATED}${de.domain.orders}`);
  await press(container, de.migrations.plan);
  for (const [safety, word] of [...Object.entries(de.safety), ['unheard-of', 'unheard-of']]) {
    expect(textOf(container)).toContain(`${word}step ${safety}`);
  }
});
