import { ProjectSdkAuthService } from './project-sdk-auth.service';

describe('ProjectSdkAuthService.applyVars', () => {
  const svc = Object.create(ProjectSdkAuthService.prototype) as any;
  const vars = { '{{ .RedirectTo }}': '/x"><a href="https:/evil.example/?a=1&b=2', '{{email}}': 'a@b.co' };

  it('escapes values that go into an HTML body', () => {
    const out = svc.applyVars('<a href="{{ .RedirectTo }}">{{email}}</a>', vars, true);
    expect(out).not.toContain('"><a href="https:');
    expect(out).toContain('&quot;&gt;&lt;a href=&quot;https:/evil.example/?a=1&amp;b=2');
    expect(out).toContain('a@b.co');
  });

  it('leaves values as they are for a subject line', () => {
    expect(svc.applyVars('Hi {{email}}', vars)).toBe('Hi a@b.co');
  });
});
