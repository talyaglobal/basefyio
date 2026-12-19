import { describe, expect, it } from 'vitest';
import { AI_DOCK_VAR, publishAiDockWidth } from '../ai-dock';

function fakeHost() {
  const vars = new Map<string, string>();
  return {
    vars,
    host: {
      style: {
        setProperty: (k: string, v: string) => void vars.set(k, v),
        removeProperty: (k: string) => vars.delete(k),
      },
    },
  };
}

describe('publishAiDockWidth', () => {
  it('publishes the docked width and clears it on cleanup', () => {
    const { host, vars } = fakeHost();
    const cleanup = publishAiDockWidth(host, 380);
    expect(vars.get(AI_DOCK_VAR)).toBe('380px');
    cleanup();
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
  });

  it('clears the variable when nothing is docked or the width is invalid', () => {
    const { host, vars } = fakeHost();
    publishAiDockWidth(host, 380);
    publishAiDockWidth(host, null);
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
    publishAiDockWidth(host, NaN);
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
  });
});
