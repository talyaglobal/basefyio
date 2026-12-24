import { act, createElement as h, Fragment, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTinyDom, mount, press, textOf, type TinyElement } from './support/tiny-dom';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';
import shell from '../../messages/en/shell.json';
import { openBranch, setOpenProject } from '@/lib/open-project';
import type { Project } from '@/lib/types';

installTinyDom();

/**
 * The real header above a project page. It sits outside the provider of the project pages, so the
 * project it shows has to reach it another way, and without a request of its own.
 */
const world = vi.hoisted(() => ({ path: '/dashboard/projects/p1/tables', requests: [] as string[], connected: [] as unknown[] }));

vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => world.path, useRouter: () => ({ push: () => {} }) }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: ReactNode }) => h('a', props, children) }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/lib/dashboard-context', () => {
  const teams = [{ id: 't1', publicId: 'abc', name: 'Acme', kind: 'COMPANY' }];
  return {
    orgPath: () => '/dashboard/org/abc',
    useViewTeam: () => ({ viewTeamId: 't1', setViewTeamId: () => {} }),
    useDashboard: () => ({ teams, inviteCount: 0, features: {}, featuresLoaded: true }),
    useOrgNoun: () => ({ on: true, org: 'organization' }),
  };
});
vi.mock('@/lib/api', () => {
  const area = (name: string) =>
    new Proxy({}, { get: (_t, call: string) => async () => (world.requests.push(`${name}.${call}`), []) });
  return { api: new Proxy({}, { get: (_t, name: string) => area(name) }) };
});
const none = vi.hoisted(() => () => null);
vi.mock('@/components/ui/typed-logo', () => ({ TypedLogo: none }));
vi.mock('@/components/ui/logo', () => ({ Logo: none }));
vi.mock('@/components/notifications-bell', () => ({ NotificationsBell: none }));
vi.mock('@/components/root-alerts-on-demand', () => ({ RootAlertsIndicator: none }));
vi.mock('@/components/changelog-widget', () => ({ ChangelogWidget: none }));
vi.mock('@/components/theme-toggle', () => ({ ThemeToggle: none }));
vi.mock('@/components/tour/tour-button', () => ({ TourButton: none, TourMenuItem: none }));
vi.mock('@/components/connection-strings-lazy', async () => {
  const { useProject } = await import('@/contexts/project-context');
  return {
    ConnectionStringsView: ({ projectId }: { projectId: string }) => {
      world.connected.push([projectId, useProject().project?.id]);
      return h('p', null, 'CONNECTION DETAILS');
    },
  };
});
// Radix draws dialogs into a portal; here an open one stands where it is written.
vi.mock('@/components/ui/dialog', () => {
  const plain = ({ children }: { children: ReactNode }) => h(Fragment, null, children);
  return { Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? h('dialog', null, children) : null), DialogContent: plain, DialogHeader: plain, DialogTitle: plain };
});

const project = (more: object = {}) =>
  ({ id: 'p1', name: 'shop', slug: 'shop', status: 'ACTIVE', teamId: 't1', previewBranch: null, branchName: null, ...more }) as Project;

let open: Awaited<ReturnType<typeof mount>> | undefined;
async function header(): Promise<TinyElement> {
  const { Header } = await import('@/components/header');
  open = await mount(
    h(NextIntlClientProvider, {
      locale: 'en', timeZone: 'UTC', messages: { shell, common, errors } as never,
      children: h(Header, { user: { email: 'a@b.co' } as never, activeTeamId: 't1', onTeamChange: () => {} }),
    }),
  );
  return open.container;
}
const crumb = (root: TinyElement) => root.all('a').find((a) => a.getAttribute('data-tour') === 'shell-branch');
const connect = (root: TinyElement) => root.all('button').find((b) => b.getAttribute('data-tour') === 'shell-connect');

beforeEach(() => Object.assign(world, { path: '/dashboard/projects/p1/tables', requests: [], connected: [] }));
afterEach(async () => {
  await open?.unmount();
  open = undefined;
  setOpenProject(null);
});

describe('the header of a project page', () => {
  it('shows the branch and Connect once the page has loaded the project, without asking for it again', async () => {
    const root = await header();
    expect([crumb(root), connect(root)]).toEqual([undefined, undefined]);
    await act(async () => setOpenProject(project()));
    expect(crumb(root)!.getAttribute('href')).toBe('/dashboard/projects/p1/branches');
    expect(textOf(crumb(root)!)).toContain('main');
    expect(connect(root)!.getAttribute('title')).toBe('Connect to shop');
    expect(world.requests.filter((r) => r !== 'projects.list')).toEqual([]);
  });

  it('opens the connection details with the project they read', async () => {
    setOpenProject(project());
    const root = await header();
    await press(root, 'Connect');
    expect(textOf(root)).toContain('CONNECTION DETAILS');
    expect(world.connected.at(-1)).toEqual(['p1', 'p1']);
  });

  it.each([
    ['another project is still on its way', '/dashboard/projects/p2/tables', project()],
    ['the page is not one of a project', '/dashboard/billing', project()],
    ['the project is being set up', '/dashboard/projects/p1', project({ status: 'PROVISIONING' })],
  ])('shows neither while %s', async (_when, path, shared) => {
    world.path = path;
    setOpenProject(shared);
    const root = await header();
    expect([crumb(root), connect(root)]).toEqual([undefined, undefined]);
  });
});

it('names a preview branch by its own name, whichever side of it is open', () => {
  expect(openBranch(project())).toEqual({ name: 'main', preview: false });
  expect(openBranch(project({ branchName: 'feat' }))).toEqual({ name: 'feat', preview: true });
  expect(openBranch(project({ previewBranch: { branchName: 'pr-7' } }))).toEqual({ name: 'pr-7', preview: true });
});
