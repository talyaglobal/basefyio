import { describe, expect, it } from 'vitest';
import { feedbackBadgeTitle, typeCountsNote } from './feedback-format';

describe('feedbackBadgeTitle', () => {
  it('says the badge counts changes, not Open items', () => {
    expect(feedbackBadgeTitle(3)).toBe(
      '3 of your feedbacks have a new status or reply since you last looked. This is not the number of Open feedbacks.',
    );
  });

  it('uses the singular for one item', () => {
    expect(feedbackBadgeTitle(1)).toMatch(/^1 of your feedbacks has a new status/);
  });
});

describe('typeCountsNote', () => {
  it('names the selected status', () => {
    expect(typeCountsNote('IN_PROGRESS')).toBe('Issues and Ideas count only feedbacks with the status In progress.');
    expect(typeCountsNote('OPEN')).toContain('status Open');
  });

  it('says every status when none is selected', () => {
    expect(typeCountsNote(null)).toBe('Issues and Ideas count feedbacks of every status.');
  });
});
