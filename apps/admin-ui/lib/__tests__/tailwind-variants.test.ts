import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import config from '../../tailwind.config';
import { GUIDE_PANEL_OPEN_CLASSES } from '../guide-panel';

/** The utilities Tailwind writes for these class names with the dashboard's real config. */
async function cssFor(classes: string): Promise<string> {
  const result = await postcss([
    tailwindcss({ ...config, content: [{ raw: `<div class="${classes}"></div>`, extension: 'html' }] }),
  ]).process('@tailwind utilities;', { from: undefined });
  return result.css;
}

describe('tailwind variants the layout depends on', () => {
  it('writes max-md: rules: the phone layout of the project pages (menu as a drawer) is built on them', async () => {
    const css = await cssFor('max-md:hidden max-md:fixed max-sm:hidden');
    expect(css).toContain('.max-md\\:hidden');
    expect(css).toContain('.max-md\\:fixed');
    expect(css).toContain('.max-sm\\:hidden');
    expect(css).toMatch(/@media not all and \(min-width: 768px\)|@media \(max-width: 767/);
  });

  it('writes the 44 px touch-target rules of the Data grid below 768 px (#569)', async () => {
    const css = await cssFor('max-md:h-11 max-md:w-11 max-md:min-h-11 max-md:!w-11 max-md:!w-[92px] max-md:-my-3 max-md:px-0 max-md:-mr-2');
    for (const c of ['max-md\\:h-11', 'max-md\\:w-11', 'max-md\\:min-h-11', 'max-md\\:\\!w-11', 'max-md\\:-my-3', 'max-md\\:px-0', 'max-md\\:-mr-2']) {
      expect(css).toContain('.' + c);
    }
    expect(css).toContain('.max-md\\:\\!w-\\[92px\\]');
  });

  it('writes mig: rules for the migration screen behind its width and height condition', async () => {
    const css = await cssFor('mig:flex');
    expect(css).toContain('html .mig\\:flex');
    expect(css).toContain('(min-width: 1200px) and (min-height: 720px)');
  });

  it('keeps every screen a plain width: an object screen silently removes the max-* variants', () => {
    const screens = { ...(config.theme?.screens ?? {}), ...((config.theme?.extend as any)?.screens ?? {}) };
    for (const [name, value] of Object.entries(screens)) expect(typeof value, `screen ${name}`).toBe('string');
  });

  it('a mig: rule outweighs a screen rule on the same element (plugin variants are written before md:)', async () => {
    const css = await cssFor('md:block mig:flex');
    expect(css).toMatch(/html \.mig\\:flex\s*\{/);
    expect(css).toMatch(/(^|[\s}{])\.md\\:block\s*\{/);
  });

  it('writes the dock rules of the page guide: lg: docked, max-[1023px]: drawer', async () => {
    const css = await cssFor(GUIDE_PANEL_OPEN_CLASSES);
    expect(css).toContain('.lg\\:relative');
    expect(css).toContain('.lg\\:w-\\[var\\(--guide-w\\)\\]');
    expect(css).toContain('.max-\\[1023px\\]\\:fixed');
    expect(css).toContain('(max-width: 1023px)');
  });
});
