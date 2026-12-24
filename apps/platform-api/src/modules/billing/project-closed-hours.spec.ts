import { ACTIVITY_TEXTS } from '../../common/text-codes/activity-texts';
import { CLOSED_TITLES, OPENED_TITLES, closedHoursInPeriod } from './project-closed-hours';

const day = (n: number, hour = 0) => new Date(Date.UTC(2026, 9, n, hour));
const period = { start: day(1), end: new Date(Date.UTC(2026, 10, 1)) };
const now = day(16);
const project = (status: string, pausedAt: Date | null = null) => ({ status, pausedAt, createdAt: new Date('2026-01-01') });
const closedOn = (d: number) => ({ title: 'Project deactivated', createdAt: day(d) });
const openedOn = (d: number, title = 'Project activated by a request') => ({ title, createdAt: day(d) });
const closed = (...args: [any, any[]]) => closedHoursInPeriod(args[0], args[1], period, now) / 24;

describe('closedHoursInPeriod', () => {
  it.each([
    ['open all along', project('ACTIVE'), [], 0],
    ['closed on the 5th, opened by a request on the 9th', project('ACTIVE'), [closedOn(5), openedOn(9)], 4],
    ['closed before the period, opened on the 9th', project('ACTIVE'), [openedOn(9)], 8],
    ['closed, opened and closed again', project('PAUSED', day(12)), [closedOn(5), openedOn(9), closedOn(12)], 8],
    ['closed twice, opened twice', project('ACTIVE'), [closedOn(2), openedOn(4), closedOn(10), openedOn(11, 'Project reactivated')], 3],
    ['closed before the period and still closed', project('PAUSED', new Date('2026-09-01')), [], 15],
    ['closed in the period without a line about it', project('PAUSED', day(14)), [], 2],
    ['lines out of order', project('ACTIVE'), [openedOn(9), closedOn(5)], 4],
  ])('%s', (_, row, events, days) => {
    expect(closed(row, events)).toBe(days);
  });

  it('a project created in the period is not closed before it existed', () => {
    expect(closed({ status: 'PAUSED', pausedAt: null, createdAt: day(10) }, [])).toBe(6);
  });

  it('knows every title the log has for a closing and an opening', () => {
    const titles = (code: string) => ACTIVITY_TEXTS.filter(([c]) => c === code).map(([, title]) => title);
    expect(CLOSED_TITLES).toEqual(titles('ACTIVITY_PROJECT_DEACTIVATED'));
    expect([...OPENED_TITLES].sort()).toEqual([...titles('ACTIVITY_PROJECT_ACTIVATED_BY_REQUEST'), ...titles('ACTIVITY_PROJECT_REACTIVATED')].sort());
  });
});
