import { expect, it } from 'vitest';
import { createdByThisRequest } from '../created-project';

const at = Date.parse('2026-12-23T12:00:00Z');

it('recognises the project a slow create request made', () => {
  expect(createdByThisRequest({ name: 'shop', createdAt: '2026-12-23T12:00:20Z' }, 'shop ', at)).toBe(true);
  expect(createdByThisRequest({ name: 'shop', createdAt: '2026-12-23T11:58:00Z' }, 'shop', at)).toBe(true);
});

it('does not take an older project with the same name for the new one', () => {
  expect(createdByThisRequest({ name: 'shop', createdAt: '2026-11-01T12:00:00Z' }, 'shop', at)).toBe(false);
  expect(createdByThisRequest({ name: 'other', createdAt: '2026-12-23T12:00:20Z' }, 'shop', at)).toBe(false);
  expect(createdByThisRequest({ name: 'shop', createdAt: '' }, 'shop', at)).toBe(false);
});
