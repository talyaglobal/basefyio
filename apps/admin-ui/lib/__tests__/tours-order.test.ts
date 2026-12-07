import { describe, expect, it } from 'vitest';
import { DEFINITIONS as CHROME } from '../tours/definitions/chrome';
import { DEFINITIONS as WORKSPACE } from '../tours/definitions/workspace';
import { ROUTES as WORKSPACE_ROUTES } from '../tours/routes/workspace';

/** #347: a new account is shown the first project, not the feedback button. */
describe('tour order for a new account', () => {
  it('starts the overview tour with "Create your first project"', () => {
    const overview = WORKSPACE.find((d) => d.id === 'overview')!;
    expect(overview.steps[0].anchor).toBe('overview-create-first');
  });

  it('runs the overview and projects page tours before the chrome tour', () => {
    const byId = new Map(WORKSPACE_ROUTES.map((r) => [r.id, r]));
    expect(byId.get('overview')?.beforeChrome).toBe(true);
    expect(byId.get('projects')?.beforeChrome).toBe(true);
  });

  it('no longer opens the chrome tour on Feedback', () => {
    const shell = CHROME.find((d) => d.id === 'shell')!;
    expect(shell.steps[0].anchor).toBe('shell-team-switcher');
    expect(shell.steps.findIndex((s) => s.anchor === 'shell-feedback')).toBeGreaterThan(4);
  });
});
