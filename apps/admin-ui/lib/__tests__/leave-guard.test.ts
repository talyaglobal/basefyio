import { describe, expect, it } from 'vitest';
import { leavingPath } from '@/lib/leave-guard';

const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const here = 'https://app.example.com/dashboard/projects/1/settings';
const link = (href: string, target = '', download = false) => ({ href, target, download });

describe('leavingPath', () => {
  it('reports an in-app link that leaves the page', () => {
    expect(leavingPath(click, link('/dashboard/projects/1/tables'), here)).toBe('/dashboard/projects/1/tables');
  });

  it('ignores clicks that keep the page', () => {
    expect(leavingPath(click, link(`${here}#danger`), here)).toBeNull();
    expect(leavingPath(click, link('/other', '_blank'), here)).toBeNull();
    expect(leavingPath(click, link('/file', '', true), here)).toBeNull();
    expect(leavingPath(click, link('https://docs.example.com/'), here)).toBeNull();
    expect(leavingPath({ ...click, metaKey: true }, link('/other'), here)).toBeNull();
    expect(leavingPath({ ...click, button: 1 }, link('/other'), here)).toBeNull();
  });
});
