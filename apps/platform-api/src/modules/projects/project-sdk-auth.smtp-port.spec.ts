import { isAllowedSmtpPort } from './project-sdk-auth.service';

/** SEC-1218-38: mail providers use unprivileged ports besides the standard ones. */
describe('isAllowedSmtpPort', () => {
  it.each([25, 465, 587, 588, 1024, 2465, 2525, 2587, 8025, 65535])('allows %p', (port) => {
    expect(isAllowedSmtpPort(port)).toBe(true);
  });

  it.each([0, 22, 80, 443, 993, 1023, 65536, -1, 587.5, Number.NaN])('refuses %p', (port) => {
    expect(isAllowedSmtpPort(port)).toBe(false);
  });
});
