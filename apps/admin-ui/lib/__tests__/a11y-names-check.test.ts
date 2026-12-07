import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** #152: the static accessible-name check that runs before every build. */
const require = createRequire(import.meta.url);
const { check } = require('../../scripts/check-a11y-names.js') as { check: (file: string) => string[] };

function issues(tsx: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'a11y-'));
  const file = join(dir, 'c.tsx');
  writeFileSync(file, tsx);
  return check(file);
}

describe('check-a11y-names', () => {
  it('flags an icon-only button without a name', () => {
    expect(issues('export const A = () => <button onClick={f}><Trash2 className="h-4 w-4" /></button>;')).toHaveLength(1);
    expect(issues('export const A = () => <Button size="icon">{open ? <X /> : <Menu />}</Button>;')).toHaveLength(1);
  });

  it('accepts a button named by aria-label, title, visible text or sr-only text', () => {
    expect(issues('export const A = () => <button aria-label="Delete row"><Trash2 /></button>;')).toEqual([]);
    expect(issues('export const A = () => <button title="Refresh"><RefreshCw /></button>;')).toEqual([]);
    expect(issues('export const A = () => <Button><Plus /> New project</Button>;')).toEqual([]);
    expect(issues('export const A = () => <button><X /><span className="sr-only">Close</span></button>;')).toEqual([]);
    expect(issues('export const A = () => <Button>{saving ? "Saving" : <Check />}</Button>;')).toEqual([]);
  });

  it('flags a switch, checkbox or select trigger with no label hook', () => {
    expect(issues('export const A = () => <Switch checked={on} />;')).toHaveLength(1);
    expect(issues('export const A = () => <Checkbox checked={on} />;')).toHaveLength(1);
    expect(issues('export const A = () => <SelectTrigger><SelectValue /></SelectTrigger>;')).toHaveLength(1);
    expect(issues('export const A = () => <Switch id="x" checked={on} />;')).toEqual([]);
    expect(issues('export const A = () => <Checkbox aria-label="Select row 1" />;')).toEqual([]);
  });
});
