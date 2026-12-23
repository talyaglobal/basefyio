import { compareVersions, parseMobileClient } from './mobile-client';

describe('the X-Basefyio-Client header', () => {
  it('reads platform, version and build', () => {
    expect(parseMobileClient('ios/1.0.0 (12)')).toEqual({ platform: 'ios', version: '1.0.0', build: 12 });
    expect(parseMobileClient(' android/10.2.33 (4001) ')).toEqual({ platform: 'android', version: '10.2.33', build: 4001 });
  });

  it.each([
    undefined,
    '',
    'ios',
    'ios/1.0 (12)',
    'ios/1.0.0',
    'ios/1.0.0 (x)',
    'web/1.0.0 (12)',
    'IOS/1.0.0 (12)',
    'ios/1.0.0-beta (12)',
    'ios/1.0.0 (12) extra',
    ['ios/1.0.0 (12)'],
  ])('refuses %p', (raw) => {
    expect(parseMobileClient(raw)).toBeNull();
  });

  it('compares versions as numbers', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });
});
