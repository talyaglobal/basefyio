import test from 'node:test';
import assert from 'node:assert/strict';
import { findSensitive, isHarmlessDemoText } from '../screenshots.mjs';

test('the export file name and the local app address of the demo project may be shown', () => {
  for (const t of [
    '1728-auto-backup-todo_app_x1y2z3-2026-12-22T03-00-12-345Z.zip',
    'project-export-todo-app-2026-12-22T03-00-12-345Z.zip',
    'http://localhost:3000',
  ]) assert.equal(isHarmlessDemoText(t), true, t);
});

test('a text that only contains such a part is still refused', () => {
  const token = 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3x';
  for (const [t, kind] of [
    [`http://localhost:3000 ${token}`, 'long token-like string'],
    [`http://localhost:3000/callback?token=${token}`, 'long token-like string'],
    ['http://postgres.internal:5432', 'internal host name'],
    ['localhost:8080', 'internal host name'],
    [`${token}.zip`, 'long token-like string'],
    [`1-auto-backup-${token}-2026-12-22T03-00-12-345Z.zip`, 'long token-like string'],
  ]) {
    assert.equal(isHarmlessDemoText(t), false, t);
    assert.ok(findSensitive([t]).includes(kind), t);
  }
});
