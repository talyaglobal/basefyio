import { ConflictException, NotFoundException } from '@nestjs/common';
import { ProjectDataService } from './project-data.service';

/** #146: an edit carries what the editor last saw, so a concurrent change is refused instead of overwritten. */
function service(opts: { updatedRows: number; rowStillThere: boolean }) {
  const sent: { sql: string; params?: unknown[] }[] = [];
  const client = {
    query: async (text: string, params?: unknown[]) => {
      const sql = text.trim().replace(/\s+/g, ' ');
      sent.push({ sql, params });
      if (sql.startsWith('UPDATE')) return { rows: opts.updatedRows ? [{ id: 1 }] : [], rowCount: opts.updatedRows };
      if (sql.startsWith('SELECT 1')) return { rows: [], rowCount: opts.rowStillThere ? 1 : 0 };
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  };
  const svc: any = Object.create(ProjectDataService.prototype);
  svc.getProjectPool = async () => ({ pool: { connect: async () => client, end: async () => {} }, project: {} });
  svc.resolveSchema = async () => 'public';
  svc.realtimeData = { publishChange: () => {} };
  return { svc: svc as ProjectDataService, sent };
}

describe('ProjectDataService.updateRow compare-and-set (#146)', () => {
  it('adds the expected old values to the WHERE clause, compared as text', async () => {
    const { svc, sent } = service({ updatedRows: 1, rowStillThere: true });
    await svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' }, undefined, { name: 'old' });
    const update = sent.find((s) => s.sql.startsWith('UPDATE'))!;
    expect(update.sql).toBe(
      'UPDATE "public"."t" SET "name" = $1 WHERE "id" IS NOT DISTINCT FROM $2 AND "name"::text IS NOT DISTINCT FROM $3::text RETURNING *',
    );
    expect(update.params).toEqual(['new', 3, 'old']);
  });

  it('keeps the old behaviour when nothing is expected', async () => {
    const { svc, sent } = service({ updatedRows: 1, rowStillThere: true });
    await svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' });
    const update = sent.find((s) => s.sql.startsWith('UPDATE'))!;
    expect(update.sql).toBe('UPDATE "public"."t" SET "name" = $1 WHERE "id" IS NOT DISTINCT FROM $2 RETURNING *');
  });

  it('answers 409 when the row exists but its value changed meanwhile', async () => {
    const { svc } = service({ updatedRows: 0, rowStillThere: true });
    await expect(svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' }, undefined, { name: 'old' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('answers 404 when the row was deleted meanwhile', async () => {
    const { svc } = service({ updatedRows: 0, rowStillThere: false });
    await expect(svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' }, undefined, { name: 'old' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('treats a null expectation as NULL, not the text "null"', async () => {
    const { svc, sent } = service({ updatedRows: 1, rowStillThere: true });
    await svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' }, undefined, { name: null });
    expect(sent.find((s) => s.sql.startsWith('UPDATE'))!.params).toEqual(['new', 3, null]);
  });
});
