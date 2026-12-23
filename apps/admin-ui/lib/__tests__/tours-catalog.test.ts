import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import tours from '@/messages/en/tours.json';
import { TOUR_DEFINITIONS } from '@/lib/tours/definitions';
import { tourCatalog, tourText } from '@/lib/tours/text';

const FILE = join(__dirname, '..', '..', 'messages', 'en', 'tours.json');

describe('tour catalog', () => {
  // After changing a definition: UPDATE_TOURS_CATALOG=1 npx vitest run lib/__tests__/tours-catalog.test.ts
  it('holds the English of the tour definitions', () => {
    const made = { ui: tours.ui, steps: tourCatalog(TOUR_DEFINITIONS) };
    if (process.env.UPDATE_TOURS_CATALOG) writeFileSync(FILE, `${JSON.stringify(made, null, 2)}\n`);
    else expect(tours).toEqual(made);
  });

  it('does not lose a step that shares its anchor with another', () => {
    for (const def of TOUR_DEFINITIONS) {
      for (const step of def.steps) expect(tourCatalog([def])[def.id][step.anchor], `${def.id}: ${step.anchor}`).toEqual({ title: step.title, text: step.text });
    }
  });

  it('gives a step the words of the catalog', () => {
    const def = TOUR_DEFINITIONS[0];
    const text = tourText({ ui: tours.ui, steps: { [def.id]: { [def.steps[0].anchor]: { title: 'Titel', text: 'Satz' } } } }, 'de');
    expect(text.steps(def, def.steps.slice(0, 2)).map((s) => s.title)).toEqual(['Titel', def.steps[1].title]);
    expect(text.ui.progress(3, 8)).toBe('3 of 8');
  });
});
