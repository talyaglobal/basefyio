import { readdirSync } from 'fs';
import { join } from 'path';
import { CUSTOMER_MAILS, ENGLISH_MAILS, mapTexts, NOW, withSwapped, world, type Scenario } from '../../../test/mail-scenarios';
import * as announcement from '../announcement-mail/announcement-content';
import { ProjectSdkAuthService } from '../projects/project-sdk-auth.service';
import { EmailService } from './email.service';

/**
 * Templates get plain data and escape it once, where they insert it. Every text any mail receives is
 * replaced here, one at a time, by one that holds HTML, quotes and a line break. Nothing has to be added
 * for a new mail: without a scenario in test/mail-scenarios.ts it fails, with one its fields are tried.
 */
const HOSTILE = `<a href="https://x.test">x</a> & "q" 'z'\r\nBcc: eve@x.test`;
const SCENARIOS = [...CUSTOMER_MAILS, ...ENGLISH_MAILS];

/** Takes finished HTML, so its text cannot be escaped: what goes into it is tried where it is built. */
const TAKES_HTML: Record<string, string> = {
  sendRendered: 'takes a function that renders the mail',
  sendRawHtml: 'the finished mail of an alert, a report or a project template',
  sendAnnouncement: 'the finished digest of renderDigest',
  plainMail: 'wraps a rendered mail',
};
/** Exported next to a template, but returns plain text (its caller escapes it). */
const PLAIN_TEXT = ['oneLine', 'functionAlertText'];

const problems = (html: string) => [
  ...(html.includes('<a href="https://x.test">') || html.includes('"q"') || html.includes("'z'") ? ['not escaped'] : []),
  ...(/&amp;(amp|lt|gt|quot|#39);/.test(html) ? ['escaped twice'] : []),
];
/** `args` once per text in it, with that text replaced. The language is ours, never the user's. */
function* variants(args: unknown[]): Generator<{ n: number; args: unknown[] }> {
  const swapAt = (n: number) => {
    let i = 0;
    const out = args.map((a) => (a === 'en' ? a : mapTexts(a, (t) => (i++ === n ? HOSTILE : t))));
    return { out, count: i };
  };
  for (let n = 0; n < swapAt(-1).count; n++) yield { n, args: swapAt(n).out };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask'] });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('every template escapes every text it is given', async () => {
  const dir = join(__dirname, 'templates');
  const modules: Array<Record<string, any>> = readdirSync(dir)
    .filter((f) => f.endsWith('.template.ts') && f !== 'base.template.ts')
    .map((f) => jest.requireActual(join(dir, f)));
  const templates = modules.flatMap((module) => Object.keys(module).filter((k) => typeof module[k] === 'function').map((name) => ({ module, name })));
  templates.push({ module: announcement, name: 'renderDigest' });
  const spied = templates
    .filter(({ name }) => !PLAIN_TEXT.includes(name) && !TAKES_HTML[name])
    .map(({ module, name }) => ({ name, original: module[name], spy: jest.spyOn(module, name) }));

  for (const s of SCENARIOS) await s.run(world());

  const found: string[] = [];
  let tried = 0;
  for (const { name, original, spy } of spied) {
    if (!spy.mock.calls.length) found.push(`${name}: no scenario in test/mail-scenarios.ts uses it`);
    for (const call of [...spy.mock.calls]) {
      for (const { n, args } of variants(call)) {
        let out: any;
        try {
          out = original(...args);
        } catch (err) {
          if (err instanceof RangeError) continue; // a date that is not one
          if (name === 'functionAlertMail' && (args[0] as any).kind === HOSTILE) continue; // picks the alert, is never shown
          throw err;
        }
        tried++;
        const html = typeof out === 'string' ? out : (out.html ?? '');
        for (const p of problems(html)) found.push(`${name}, text ${n} of ${JSON.stringify(call).slice(0, 200)}: ${p}`);
      }
    }
  }
  expect([...new Set(found)]).toEqual([]);
  expect(tried).toBeGreaterThan(200);
});

it('every method that sends a mail passes its texts on unescaped, and keeps the subject one plain line', async () => {
  const methods = Object.getOwnPropertyNames(EmailService.prototype).filter(
    (m) => /^send[A-Z]/.test(m) && !['sendSmtp', 'sendRelay', 'sendTsmartsend'].includes(m),
  );
  const calls: Array<{ method: string; args: unknown[] }> = [];
  for (const s of SCENARIOS) {
    const w = world();
    for (const method of methods) {
      const original = (w.email as any)[method].bind(w.email);
      (w.email as any)[method] = (...args: unknown[]) => (calls.push({ method, args }), original(...args));
    }
    await s.run(w);
  }
  expect(methods.filter((m) => !calls.some((c) => c.method === m))).toEqual([]);

  const found: string[] = [];
  for (const { method, args } of calls.filter((c) => !TAKES_HTML[c.method])) {
    for (const v of variants(args)) {
      const { email, sent } = world();
      await (email as any)[method](...v.args);
      expect([method, sent.length]).toEqual([method, 1]);
      found.push(...faults(`${method}, text ${v.n}`, sent));
    }
  }
  expect([...new Set(found)]).toEqual([]);
});

/** The scenarios whose mail is built by a service from what it reads. */
const BUILT_BY_SERVICES = SCENARIOS.filter((s) =>
  /^(plan usage|function|feedback update|status incident|product news: (one|eight)|project mail|root alert)/.test(s.name),
);
it.each(BUILT_BY_SERVICES.map((s): [string, Scenario] => [s.name, s]))('%s: the service does not escape a second time', async (_name, s) => {
  const found: string[] = [];
  let shown = 0;
  for (let n = 0; ; n++) {
    const w = world();
    const swapped = await withSwapped(n, HOSTILE, async () => s.run(w)).catch((err) => {
      if (err instanceof RangeError) return true; // a date that is not one
      throw err;
    });
    if (!swapped) break;
    if (w.sent.some((m) => m.html.includes('&lt;a href=&quot;https://x.test&quot;&gt;'))) shown++;
    found.push(...faults(`text ${n}`, w.sent));
  }
  expect([...new Set(found)]).toEqual([]);
  if (s.name !== 'function alert: test') expect(shown).toBeGreaterThan(0);
});

function faults(where: string, sent: Array<{ subject: string; html: string }>): string[] {
  return sent.flatMap((m) => [
    ...problems(m.html).map((p) => `${where}: ${p}`),
    ...(/[\r\n]/.test(m.subject) ? [`${where}: line break in the subject`] : []),
    ...(/&(amp|lt|quot|#39);/.test(m.subject) ? [`${where}: escaped subject`] : []),
  ]);
}

it('a name reads once escaped in HTML and plain in the subject and the text part', async () => {
  const { email, sent } = world();
  await email.sendWelcome('ada@example.test', 'Tom & Jerry');
  await email.sendTeamInvite('ada@example.test', 'Ada', 'Tom & Jerry', 'Acme', false);
  await email.sendAccountExportCode('ada@example.test', 'Tom & Jerry', '123456');
  for (const m of sent) {
    expect(m.html).toContain('Tom &amp; Jerry');
    expect(m.html).not.toContain('&amp;amp;');
    expect(m.text).toContain('Tom & Jerry');
  }
  expect(sent[0].subject).toContain('Tom & Jerry');
});

it('a project name fills a template as it is written, `$` patterns included', async () => {
  const name = "Shop $& $` $'";
  const { email, sent } = world();
  const sdkAuth: any = Object.create(ProjectSdkAuthService.prototype);
  Object.assign(sdkAuth, { email, authConfig: { getRaw: async () => ({ welcomeSubject: 'Hi {{project_name}}', welcomeBody: '<p>{{project_name}}</p>' }) } });
  await sdkAuth.sendProjectEmail('p1', 'ada@example.test', name, 'welcome', {});
  expect(sent[0]).toMatchObject({ subject: `Hi ${name}`, html: '<p>Shop $&amp; $` $&#39;</p>' });
});
