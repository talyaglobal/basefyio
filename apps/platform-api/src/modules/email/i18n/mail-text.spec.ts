import { Logger } from '@nestjs/common';
import { catalogMessage, setCatalogForTest } from './mail-catalog';
import { mailText, raw } from './mail-text';

beforeAll(() => Logger.overrideLogger(false));
afterEach(() => setCatalogForTest('tr', null));
const tr = (messages: Record<string, string>) => setCatalogForTest('tr', messages);
const KEY = 'team.invite.invitedBy';
const read = (values: any = { inviter: 'Ada' }) => mailText('tr', 'team.invite')('invitedBy', values);

describe('mailText', () => {
  it('uses the translation, and English under it', () => {
    tr({ [KEY]: '{inviter} davet etti' });
    expect(read()).toBe('Ada davet etti');
    expect(mailText('tr', 'team.invite')('title')).toBe("You've been invited!");
  });

  it.each([
    ['is empty', ''],
    ['is not valid ICU', '{inviter davet etti'],
    ['uses an argument the mail does not have', '{someone} davet etti'],
    ['uses a tag the mail does not have', '<i>{inviter}</i> davet etti'],
    ['has an unknown plural argument', '{count, plural, other {# kişi}}'],
  ])('falls back to English when the translation %s', (_why, message) => {
    tr({ [KEY]: message });
    expect(read()).toBe('Invited by Ada');
  });

  it('falls back to English when the language has no messages at all', () => {
    setCatalogForTest('ja', {});
    expect(mailText('ja', 'team.invite')('invitedBy', { inviter: 'Ada' })).toBe('Invited by Ada');
    setCatalogForTest('ja', null);
    // A language without a folder reads as empty too.
    expect(catalogMessage('zz', KEY)).toBeUndefined();
    setCatalogForTest('zz', null);
  });

  it('never prints a key', () => {
    expect(mailText('tr', 'team.invite')('nope')).toBe('');
  });

  it('escapes values and text, in tags too, and leaves given HTML alone', () => {
    tr({ [KEY]: '<b>{inviter} & x</b> {inviter}' });
    expect(read({ inviter: '<i>"O\'Neil"</i>' })).toBe(
      '<strong>&lt;i&gt;&quot;O&#39;Neil&quot;&lt;/i&gt; &amp; x</strong> &lt;i&gt;&quot;O&#39;Neil&quot;&lt;/i&gt;',
    );
    expect(read({ inviter: raw('<u>A</u>') })).toBe('<strong><u>A</u> &amp; x</strong> <u>A</u>');
  });

  it('reads a value as text, never as a message', () => {
    expect(mailText('en', 'team.invite')('invitedBy', { inviter: '{team} <b>x</b> # \'{' })).toBe('Invited by {team} &lt;b&gt;x&lt;/b&gt; # &#39;{');
  });

  it('gives subjects as plain text', () => {
    expect(mailText('en', 'team.invite').text('subject', { inviter: "O'Neil & <x>", team: 'A&B' })).toBe("O'Neil & <x> invited you to join A&B on basefyio");
  });

  it('counts in the plural forms of the language', () => {
    setCatalogForTest('ru', { 'projects.sleepWarning.daysLeft': '{days, plural, one {# день} few {# дня} many {# дней} other {# дня}}' });
    const t = mailText('ru', 'projects.sleepWarning');
    expect([1, 3, 5].map((days) => t('daysLeft', { days }))).toEqual(['1 день', '3 дня', '5 дней']);
    setCatalogForTest('ru', null);
  });
});
