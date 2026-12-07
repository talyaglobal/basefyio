import { describe, expect, it } from 'vitest';
import { hostedLoginInfo } from '../hosted-login';

describe('hostedLoginInfo (#365)', () => {
  it('names the login page, its host and the route that starts a sign-in', () => {
    const info = hostedLoginInfo({
      keycloakUrl: 'https://auth.example.com/',
      keycloakRealm: 'proj_abc',
      restUrl: 'https://api.example.com/api/rest/v1',
    })!;
    expect(info.pageBase).toBe('https://auth.example.com/realms/proj_abc');
    expect(info.host).toBe('auth.example.com');
    expect(info.startUrl('passkey')).toBe('https://api.example.com/api/rest/v1/auth/signin/passkey?redirect_to=');
  });

  it('is null while the connection details are missing', () => {
    expect(hostedLoginInfo({ keycloakUrl: '', keycloakRealm: 'r', restUrl: 'x' })).toBeNull();
    expect(hostedLoginInfo({ keycloakUrl: 'not a url', keycloakRealm: 'r', restUrl: 'https://a/b' })).toBeNull();
  });
});
