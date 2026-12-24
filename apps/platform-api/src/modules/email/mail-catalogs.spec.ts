import { CUSTOMER_MAILS, ENGLISH_MAILS, NOW, pseudoMessages, render, type Scenario, type SentMail } from '../../../test/mail-scenarios';
import { readdirSync } from 'fs';
import * as catalog from './i18n/mail-catalog';

/**
 * Every mail to a customer or visitor, through its real send site: the English one is kept as a
 * snapshot, and in the pseudo-locale no English sentence may be left.
 */
const collapseHead = (html: string) => html.replace(/<head>[\s\S]*?<\/head>/, '<head>…</head>');
const all = async (list: Scenario[], locale: string | null) => {
  const out: Array<SentMail & { name: string }> = [];
  for (const s of list) {
    const mails = await render(s, locale);
    expect([s.name, mails.length > 0]).toEqual([s.name, true]);
    mails.forEach((m) => out.push({ name: s.name, ...m }));
  }
  return out;
};

let read: jest.SpyInstance;
beforeEach(() => {
  // Only the clock is faked: the scenarios wait for real promises and timers.
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask'] });
  read = jest.spyOn(catalog, 'catalogMessage');
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete process.env.I18N_EMAIL_LOCALES;
});

describe('English mails', () => {
  it('are the ones that were always sent', async () => {
    const mails = await all(CUSTOMER_MAILS, null);
    expect(mails).toHaveLength(59);
    expect(/<head>[\s\S]*<\/head>/.exec(mails[0].html)?.[0]).toMatchSnapshot('head');
    for (const m of mails) {
      expect({ subject: m.subject, html: collapseHead(m.html), text: m.text }).toMatchSnapshot(m.name);
    }
  });

  it('use every message of the catalogs', async () => {
    await all(CUSTOMER_MAILS, null);
    const used = new Set(read.mock.calls.map((c) => c[1]));
    expect(catalog.englishKeys().filter((k) => !used.has(k))).toEqual([]);
  });

  it('go out unchanged to an account with another language while that language is not switched on', async () => {
    const before = await all(CUSTOMER_MAILS, null);
    expect(await all(CUSTOMER_MAILS, 'tr')).toEqual(before);
    process.env.I18N_EMAIL_LOCALES = 'en,de';
    expect(await all(CUSTOMER_MAILS, 'tr')).toEqual(before);
  });
});

describe('the pseudo-locale', () => {
  beforeAll(() => catalog.setCatalogForTest('en-XA', pseudoMessages()));
  afterAll(() => catalog.setCatalogForTest('en-XA', null));

  /** What the scenarios put in, what `Intl` writes, and what stays English on purpose; longest first. */
  const DATA = [
    'Summary <\\d>', 'Entry \\d & more', 'Entry \\d', // the changelog
    'Sign-in <slow>', 'Looking & fixing', 'API, Auth', // an incident and its components
    'Charts <b>are</b> empty', 'Charts are empty', 'Fixed\\.\\s+Please <check>', 'Ops & Co', 'Ops', // what people typed
    'Europe/Istanbul', 'December \\d+, \\d+', 'at \\d+:\\d+ [AP]M UTC', 'US\\$|USD', '[GM]B',
    'ada@example\\.test', 'Ada & Co', 'Ada', 'ada', "Grace O'Neil", 'Grace <x>', "O'Neil", 'Acme & Co', 'Shop <db>', 'Shop', 'Pro', 'Free',
    'Google', 'GitHub', 'Firefox', 'Engineer & more', 'BF-ABC123', 'EQ-XYZ789', 'hello', 'basefyio\\.com', 'basefyio', 'beta|BETA',
  ];
  const withoutData = (text: string) => text.replace(/https?:\/\/[^\s)]+/g, '').replace(new RegExp(DATA.join('|'), 'g'), '');

  it('leaves no English text in any customer mail', async () => {
    process.env.I18N_EMAIL_LOCALES = 'en-XA';
    const mails = await all(CUSTOMER_MAILS, 'en-XA');
    expect(mails).toHaveLength(59);
    const left: string[] = [];
    for (const m of mails) {
      expect([m.name, m.html.includes('lang="en-XA" dir="ltr"')]).toEqual([m.name, true]);
      expect([m.name, m.html.includes('<html lang="en">')]).toEqual([m.name, false]);
      for (const word of withoutData(`${m.subject}\n${m.text}`).match(/\p{L}+/gu) ?? []) {
        if (/^[A-Za-z]{2,}$/.test(word)) left.push(`${m.name}: ${word}`);
      }
    }
    expect(left).toEqual([]);
    // Nothing fell back to English. (The feedback lines are read once more for the live notice, which is English.)
    expect(read.mock.calls.filter(([locale, key]) => locale === 'en' && !key.startsWith('feedback.update.'))).toEqual([]);
  });

  it('does not touch operator mail, the mail of a customer project or the import mail', async () => {
    const before = await all(ENGLISH_MAILS, null);
    process.env.I18N_EMAIL_LOCALES = 'en-XA';
    expect(await all(ENGLISH_MAILS, 'en-XA')).toEqual(before);
    for (const m of before) expect(m.html).not.toContain('en-XA');
  });

  it('is never used in production', async () => {
    const env = process.env.NODE_ENV;
    process.env.I18N_EMAIL_LOCALES = 'en-XA';
    process.env.NODE_ENV = 'production';
    try {
      const [mail] = await render(CUSTOMER_MAILS[0], 'en-XA');
      expect(mail.subject).toBe('Verify your email to join basefyio');
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});

describe('the translated languages', () => {
  const translated = readdirSync(catalog.MESSAGES_DIR).filter((dir) => dir !== 'en' && !dir.startsWith('.'));
  const each = translated.length ? it.each(translated) : it.skip.each(['(none)']);

  // The real catalogs through the real send sites: a message that does not compile, or that asks for a
  // value its mail does not give, would be sent in English without anyone noticing.
  each('%s: every customer mail is written in it and nothing falls back to English', async (locale) => {
    process.env.I18N_EMAIL_LOCALES = locale;
    const mails = await all(CUSTOMER_MAILS, locale);
    expect(mails).toHaveLength(59);
    for (const m of mails) expect([m.name, m.html.includes(`lang="${locale}" dir="ltr"`)]).toEqual([m.name, true]);
    expect(read.mock.calls.filter(([from, key]) => from === 'en' && !key.startsWith('feedback.update.'))).toEqual([]);
  });
});

describe('another language', () => {
  const named = (name: string) => CUSTOMER_MAILS.find((s) => s.name === name)!;
  afterEach(() => ['ar', 'de'].forEach((l) => catalog.setCatalogForTest(l, null)));

  it('writes dates and money the way the reader does, and keeps USD', async () => {
    process.env.I18N_EMAIL_LOCALES = 'de';
    catalog.setCatalogForTest('de', {
      'billing.paymentFailed.intro': 'Offen: <b>{amount}</b> ({plan}, {team}).',
      'billing.paymentFailed.freezeOn': 'Gesperrt am <b>{date}</b>.',
    });
    const [mail] = await render(named('payment failed'), 'de');
    expect(mail.html).toContain('<strong>1.234,50\u00a0$</strong> (Pro, Acme &amp; Co)');
    expect(mail.html).toContain('Gesperrt am <strong>30. Dezember 2026</strong>.');
    // A message this catalog does not have is English, never a key.
    expect(mail.subject).toBe('Payment failed for Acme & Co');
  });

  it('breaks Korean lines between words, and leaves the other languages alone', async () => {
    const wrapper = async (locale: string | null) => {
      if (locale) process.env.I18N_EMAIL_LOCALES = locale;
      const [mail] = await render(named('welcome'), locale);
      return /<div class="wrapper"[^>]*>/.exec(mail.html)![0];
    };
    expect(await wrapper('ko')).toBe('<div class="wrapper" lang="ko" dir="ltr" style="word-break: keep-all; overflow-wrap: break-word;">');
    expect(await wrapper('ja')).toBe('<div class="wrapper" lang="ja" dir="ltr">');
    delete process.env.I18N_EMAIL_LOCALES;
    expect(await wrapper(null)).toBe('<div class="wrapper">');
  });

  it('mirrors a right-to-left mail and marks English data as English', async () => {
    process.env.I18N_EMAIL_LOCALES = 'ar';
    catalog.setCatalogForTest('ar', {});
    const [mail] = await render(named('product news: one entry'), 'ar');
    expect(mail.html).toContain('<html lang="ar" dir="rtl">');
    expect(mail.html).toContain('<div class="wrapper" lang="ar" dir="rtl">');
    expect(mail.html).toContain('border-right: 4px solid #2563eb');
    expect(mail.html).not.toContain('border-left: 4px');
    expect(mail.html).toMatch(/<a href="[^"]+" target="_blank" lang="en" dir="ltr"[^>]*>Entry 0 &amp; more<\/a>/);
  });
});
