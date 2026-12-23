import { world } from '../../../test/mail-scenarios';
import { EmailProcessor } from './email.processor';

/** Jobs wait in Redis across a release: one written by an older API has no language and must still go out. */
describe('EmailProcessor', () => {
  afterEach(() => delete process.env.I18N_EMAIL_LOCALES);
  const job = (extra: object = {}) =>
    ({ id: '1', data: { type: 'imported-user-credentials', to: 'ada@example.test', username: 'ada', tempPassword: 'pw', projectName: 'Shop', ...extra } }) as any;
  const run = async (data: any) => {
    const w = world('tr');
    await new EmailProcessor(w.email).process(data);
    expect(w.sent).toHaveLength(1);
    return w.sent[0];
  };

  it('sends a job without a language, and one with a language, in English', async () => {
    process.env.I18N_EMAIL_LOCALES = 'en,tr';
    const old = await run(job());
    expect(old.subject).toBe('Your Shop account has been migrated to basefyio');
    expect(old.html).toContain('<html lang="en">');
    expect(await run(job({ locale: 'tr' }))).toEqual(old);
  });
});
