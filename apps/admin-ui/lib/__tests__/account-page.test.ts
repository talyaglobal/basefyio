import { act, createElement as h, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installTinyDom, mount, press, textOf, type TinyElement } from './support/tiny-dom';
import account from '../../messages/en/account.json';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';

installTinyDom();

/** The settings the old profile page had alone now live here; its address only forwards. */
const world = vi.hoisted(() => ({ github: null as string | null, saved: [] as unknown[], feedback: [] as boolean[] }));

const profile = () => ({
  id: 'u1', email: 'ada@example.com', firstName: 'Ada', lastName: 'L', role: 'USER', authProvider: 'local', avatarUrl: null,
  notifySignIn: false, notifyTeamInvite: true, githubUsername: world.github,
});
const redirect = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {}, warning: () => {} } }));
vi.mock('next/navigation', () => ({ redirect, useRouter: () => ({ replace: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/dashboard-context', () => ({ useDashboard: () => ({ refreshUser: () => {}, refreshProfile: () => {} }) }));
vi.mock('@/lib/tour-prefs', () => ({ useTourPrefs: () => ({ loaded: false, seen: [] }) }));
vi.mock('@/lib/notifications-context', () => ({
  useNotifications: () => ({
    browserNotificationsEnabled: true, setBrowserNotificationsEnabled: () => {},
    feedbackNotificationsEnabled: true, setFeedbackNotificationsEnabled: (on: boolean) => world.feedback.push(on),
  }),
}));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }));
vi.mock('@/components/download-my-data', () => ({ DownloadMyData: () => null }));
vi.mock('@/components/language-switcher', () => ({ LanguageSetting: () => h('p', null, 'LANGUAGE CARD') }));
vi.mock('@/lib/api', () => ({
  api: {
    auth: {
      getProfile: async () => profile(),
      getProductNews: async () => ({ productNews: false }),
      updateProfile: async (changes: { githubUsername?: string }) => {
        world.saved.push(changes);
        world.github = changes.githubUsername || null;
        return profile();
      },
    },
  },
}));

let open: Awaited<ReturnType<typeof mount>> | undefined;
async function page(): Promise<TinyElement> {
  const { default: AccountPage } = await import('@/app/dashboard/account/page');
  const wrap = (children: ReactNode) => h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: { account, common, errors } as never, children });
  open = await mount(wrap(h(AccountPage)));
  return open.container;
}
beforeEach(() => Object.assign(world, { github: null, saved: [], feedback: [] }));
afterEach(async () => {
  await open?.unmount();
});

it('forwards the old profile address to the account page', async () => {
  (await import('@/app/dashboard/profile/page')).default();
  expect(redirect).toHaveBeenCalledWith('/dashboard/account');
});

it('offers the language and the feedback updates switch', async () => {
  const root = await page();
  expect(textOf(root)).toContain('LANGUAGE CARD');
  const feedback = root.all('button').find((b) => b.getAttribute('aria-labelledby') === 'account-feedback-updates')!;
  const key = Object.keys(feedback).find((k) => k.startsWith('__reactProps$'))!;
  await act(async () => (feedback as unknown as Record<string, { onClick: () => void }>)[key].onClick());
  expect(world.feedback).toEqual([false]);
});

it('lets a GitHub name linked earlier be removed, and shows no card without one', async () => {
  world.github = 'octocat';
  const root = await page();
  expect(textOf(root)).toContain('octocat');
  await press(root, 'Unlink');
  expect(world.saved).toEqual([{ githubUsername: '' }]);
  expect(textOf(root)).not.toContain('GitHub account');
});
