import { projectMailHtml, type ProjectMailType } from './project-mail-html';
import { sesSmtpPassword } from './ses-smtp-password';

describe('sesSmtpPassword', () => {
  // The secret key is the example AWS prints in its own documentation; the expected value was computed separately.
  const secret = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');
  const password = ['BMW5RDrXmmVs0lV7GpI4oL', 'kHXpZ4stDsk6q91z1g38Pk'].join('');

  it('derives the password from the secret key, for one region', () => {
    expect(sesSmtpPassword(secret, 'eu-west-1')).toBe(password);
    expect(sesSmtpPassword(secret, 'us-east-1')).not.toBe(password);
  });

  it('keeps a value that is an SES SMTP password already', () => {
    expect(sesSmtpPassword(password, 'us-east-1')).toBe(password);
  });
});

describe('projectMailHtml', () => {
  const vars = {
    otp: '123456',
    verify_url: 'https://api.example.test/verify',
    invite_url: 'https://api.example.test/invite',
    magic_link_url: 'https://api.example.test/magic',
    confirm_url: 'https://api.example.test/confirm',
    new_email: 'new@example.com',
  };
  it.each<[ProjectMailType, string[]]>([
    ['verify', ['123456', vars.verify_url]],
    ['reset', ['123456']],
    ['welcome', ['Acme']],
    ['invite', [vars.invite_url, 'Acme']],
    ['magic_link', ['123456', vars.magic_link_url]],
    ['change_email', ['123456', vars.confirm_url, 'new@example.com']],
    ['reauth', ['123456']],
  ])('%s carries what its reader needs', (type, parts) => {
    const html = projectMailHtml(type, 'ada@example.com', 'Acme', vars);
    for (const part of parts) expect(html).toContain(part);
    expect(html).not.toMatch(/N\/A|undefined/);
  });
});
