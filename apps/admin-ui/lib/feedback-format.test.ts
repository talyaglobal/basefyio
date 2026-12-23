import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import feedbacks from '../messages/en/feedbacks.json';
import shell from '../messages/en/shell.json';
import { activityActionLabel, activityDetailLabel, feedbackBadgeCounts, feedbackBadgeKind, rootAttentionCount, unreadByStatus, newCommentIds, feedbackIsNew, typeCountsNote } from './feedback-format';

const t = createTranslator({ locale: 'en', messages: { shell }, namespace: 'shell.nav.feedbackBadge' });
const feedbackBadgeTitle = (changed: number, awaiting = 0) => t(feedbackBadgeKind(changed, awaiting), { changed, awaiting });

const tCounts = createTranslator({ locale: 'en', messages: { feedbacks }, namespace: 'feedbacks.typeCounts' });
const tActivity = createTranslator({ locale: 'en', messages: { feedbacks }, namespace: 'feedbacks.activity' });

describe('feedbackBadgeKind and its message', () => {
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
    expect(typeCountsNote('IN_PROGRESS', tCounts)).toBe('Issues and Ideas count only feedbacks with the status In progress.');
    expect(typeCountsNote('OPEN', tCounts)).toContain('status Open');
  });

  it('says every status when none is selected', () => {
    expect(typeCountsNote(null, tCounts)).toBe('Issues and Ideas count feedbacks of every status.');
  });
});

describe('feedbackBadgeTitle with awaiting replies', () => {
  it('explains both counts', () => {
    expect(feedbackBadgeTitle(2, 1)).toBe(
      '1 of your feedbacks is awaiting your reply; 2 of your feedbacks have a new status or reply since you last looked. This is not the number of Open feedbacks.',
    );
  });

  it('explains only the awaiting count when nothing changed', () => {
    expect(feedbackBadgeTitle(0, 3)).toBe(
      '3 of your feedbacks are awaiting your reply. This is not the number of Open feedbacks.',
    );
  });
});

describe('feedbackBadgeCounts', () => {
  const row = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, userId: 'me', status, ...extra });

  it('counts an awaiting item whose last comment is not mine, and not one I answered', () => {
    const rows = [
      row('a', 'AWAITING_REPLY', { lastCommentByUserId: 'root' }),
      row('b', 'AWAITING_REPLY', { lastCommentByUserId: 'me' }),
      row('c', 'AWAITING_REPLY', { lastCommentByUserId: null }),
      row('d', 'OPEN'),
    ];
    expect(feedbackBadgeCounts(rows, 'me', () => false)).toEqual({ total: 2, changed: 0, awaiting: 2 });
  });

  it('does not count one item twice when it changed and awaits a reply', () => {
    const rows = [row('a', 'AWAITING_REPLY', { lastCommentByUserId: 'root' }), row('b', 'DONE')];
    expect(feedbackBadgeCounts(rows, 'me', () => true)).toEqual({ total: 2, changed: 2, awaiting: 1 });
  });

  it('ignores other people items and deleted ones', () => {
    const rows = [
      { id: 'x', userId: 'other', status: 'AWAITING_REPLY', lastCommentByUserId: 'root' },
      row('y', 'AWAITING_REPLY', { deletedAt: '2026-12-01' }),
    ];
    expect(feedbackBadgeCounts(rows, 'me', () => true)).toEqual({ total: 0, changed: 0, awaiting: 0 });
  });
});

describe('activityDetailLabel', () => {
  it('names the new status', () => {
    expect(activityDetailLabel('IN_PROGRESS -> AWAITING_REPLY', tActivity)).toBe('In progress -> Awaiting reply');
  });
});

describe('activityActionLabel', () => {
  it('names a known action and writes an unknown one from its code', () => {
    expect(activityActionLabel('STATUS_CHANGED', tActivity)).toBe('Status changed');
    expect(activityActionLabel('SOMETHING_ELSE', tActivity)).toBe('Something else');
  });
});

describe('rootAttentionCount', () => {
  it('counts unanswered OPEN items and items whose newest comment is the reporter\'s', () => {
    const rows = [
      { id: 'a', userId: 'u1', status: 'OPEN', lastCommentByUserId: null },
      { id: 'b', userId: 'u1', status: 'OPEN', lastCommentByUserId: 'staff' },
      { id: 'c', userId: 'u1', status: 'IN_PROGRESS', lastCommentByUserId: 'u1' },
      { id: 'd', userId: 'u1', status: 'IN_PROGRESS', lastCommentByUserId: 'staff' },
      { id: 'e', userId: 'u1', status: 'AWAITING_REPLY', lastCommentByUserId: 'staff' },
      { id: 'f', userId: 'u1', status: 'OPEN', lastCommentByUserId: null, deletedAt: 'x' },
    ];
    expect(rootAttentionCount(rows)).toBe(2);
  });
});

describe('unreadByStatus', () => {
  const rows = [
    { id: 'a', userId: 'u1', status: 'OPEN', commentCount: 0, lastCommentByUserId: null },
    { id: 'c', userId: 'u1', status: 'IN_PROGRESS', commentCount: 3, lastCommentByUserId: 'u1' },
    { id: 'd', userId: 'u1', status: 'IN_PROGRESS', commentCount: 2, lastCommentByUserId: 'staff' },
  ];
  it('counts ROOT attention items per status and drops them once seen at the same signature', () => {
    expect(unreadByStatus(rows, 'root', true, null)).toEqual({ OPEN: 1, IN_PROGRESS: 1 });
    expect(unreadByStatus(rows, 'root', true, { a: 'OPEN|0', c: 'IN_PROGRESS|3' })).toEqual({});
    expect(unreadByStatus(rows, 'root', true, { a: 'OPEN|0', c: 'IN_PROGRESS|2' })).toEqual({ IN_PROGRESS: 1 });
  });
  it('counts the reporter own awaiting and changed items only', () => {
    const own = [{ id: 'x', userId: 'me', status: 'AWAITING_REPLY', lastCommentByUserId: 'staff' }, { id: 'y', userId: 'other', status: 'AWAITING_REPLY', lastCommentByUserId: 'staff' }];
    expect(unreadByStatus(own, 'me', false, null)).toEqual({ AWAITING_REPLY: 1 });
  });
});

describe('newCommentIds', () => {
  const cm = (id: string, userId: string, at: string) => ({ id, userId, createdAt: at });
  it('reporter: comments past the seen count by someone else', () => {
    const fb = { id: 'f', userId: 'me', status: 'IN_PROGRESS' };
    const cs = [cm('a', 'me', '1'), cm('b', 'staff', '2'), cm('c', 'staff', '3')];
    expect([...newCommentIds(fb, cs, 'me', false, { f: 'IN_PROGRESS|1' })].sort()).toEqual(['b', 'c']);
    expect(newCommentIds(fb, cs, 'me', false, null).size).toBe(0);
    expect(newCommentIds(fb, cs, 'me', false, { f: 'IN_PROGRESS|3' }).size).toBe(0);
  });
  it('ROOT: trailing reporter comments while the item needs the team and is not seen', () => {
    const fb = { id: 'f', userId: 'rep', status: 'IN_PROGRESS' };
    const cs = [cm('a', 'rep', '1'), cm('b', 'staff', '2'), cm('c', 'rep', '3'), cm('d', 'rep', '4')];
    expect([...newCommentIds(fb, cs, 'root', true, null)].sort()).toEqual(['c', 'd']);
    expect(newCommentIds(fb, cs, 'root', true, { f: 'IN_PROGRESS|4' }).size).toBe(0);
    expect(newCommentIds({ ...fb, status: 'AWAITING_REPLY' }, cs, 'root', true, null).size).toBe(0);
  });
});

describe('feedbackIsNew', () => {
  it('ROOT: a brand new OPEN feedback and a reporter reply are new until seen at that signature', () => {
    const open = { id: 'n', userId: 'rep', status: 'OPEN' };
    expect(feedbackIsNew(open, [], 'root', true, null)).toBe(true);
    expect(feedbackIsNew(open, [], 'root', true, { n: 'OPEN|0' })).toBe(false);
    expect(feedbackIsNew({ ...open, status: 'CLOSED' }, [], 'root', true, null)).toBe(false);
  });
  it('reporter: a changed status or a waiting reply', () => {
    const fb = { id: 'f', userId: 'me', status: 'DONE' };
    expect(feedbackIsNew(fb, [], 'me', false, { f: 'IN_PROGRESS|0' })).toBe(true);
    expect(feedbackIsNew(fb, [], 'me', false, { f: 'DONE|0' })).toBe(false);
    expect(feedbackIsNew({ ...fb, status: 'AWAITING_REPLY' }, [{ id: 'c', userId: 'staff', createdAt: '1' }], 'me', false, null)).toBe(true);
  });
});
