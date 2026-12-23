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
      'UPDATE "public"."t" SET "name" = $1 WHERE "id" = $2 AND "name"::text IS NOT DISTINCT FROM $3::text RETURNING *',
    );
    expect(update.params).toEqual(['new', 3, 'old']);
  });

  it('keeps the old behaviour when nothing is expected', async () => {
    const { svc, sent } = service({ updatedRows: 1, rowStillThere: true });
    await svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' });
    const update = sent.find((s) => s.sql.startsWith('UPDATE'))!;
    expect(update.sql).toBe('UPDATE "public"."t" SET "name" = $1 WHERE "id" = $2 RETURNING *');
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

  it('numbers the existence check from $1 (own parameter list), for one and several SET columns', async () => {
    const one = service({ updatedRows: 0, rowStillThere: true });
    await expect(
      one.svc.updateRow('p', 'u', 't', { id: 3 }, { name: 'new' }, undefined, { name: 'old' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const exists1 = one.sent.find((s) => s.sql.startsWith('SELECT 1'))!;
    expect(exists1.sql).toBe('SELECT 1 FROM "public"."t" WHERE "id" = $1 LIMIT 1');
    expect(exists1.params).toEqual([3]);

    const many = service({ updatedRows: 0, rowStillThere: true });
    await expect(
      many.svc.updateRow('p', 'u', 't', { a: 1, b: 2 }, { x: 'n', y: 'm', z: 'k' }, undefined, { x: 'o' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const existsN = many.sent.find((s) => s.sql.startsWith('SELECT 1'))!;
    expect(existsN.sql).toBe(
      'SELECT 1 FROM "public"."t" WHERE "a" = $1 AND "b" = $2 LIMIT 1',
    );
    expect(existsN.params).toEqual([1, 2]);
  });

  it('numbers a ctid address the same way', async () => {
    const { svc, sent } = service({ updatedRows: 0, rowStillThere: true });
    await expect(
      svc.updateRow('p', 'u', 't', { _bf_ctid: '77/901/(0,1)' }, { name: 'new' }, undefined, { name: 'old' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(sent.find((s) => s.sql.startsWith('UPDATE'))!.sql).toContain('WHERE tableoid = $2::oid AND xmin::text = $3 AND ctid = $4::tid AND');
    expect(sent.find((s) => s.sql.startsWith('SELECT 1'))!.sql).toBe('SELECT 1 FROM "public"."t" WHERE tableoid = $1::oid AND xmin::text = $2 AND ctid = $3::tid LIMIT 1');
  });
});
