// See public-api.supabase-compat.spec.ts for why ProjectsService is stubbed.
jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../realtime-data/realtime-data.service', () => ({
  RealtimeDataService: class {
    publishChange = jest.fn();
  },
}));

import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { DataApiGuard } from '../../common/guards/data-api.guard';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { ProjectsService } from './projects.service';
import { PublicApiController } from './public-api.controller';
import { PublicApiService } from './public-api.service';
import { isSupabaseCompat } from './postgrest/compat';
import { fixtureSchema } from './postgrest/test-fixtures';
import { ifMatchSatisfied, parseIfMatchTags } from './postgrest/etag';

/**
 * Conditional requests on the REST data API (#577): a GET answers 304 for a matching If-None-Match,
 * and a PATCH or DELETE with If-Match runs only while the rows still read as that ETag says (412
 * otherwise, nothing written). Requests without the headers are unchanged.
 */

let rows: Record<string, unknown>[] = [];
const statements: string[] = [];
const client = {
  query: jest.fn(async (sql: string) => {
    statements.push(sql);
    if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: rows.length }], rowCount: 1 };
    return { rows, rowCount: rows.length };
  }),
};
const writes = () => statements.filter((s) => /^\s*(UPDATE|DELETE)/.test(s));

const PROJECT = '00000000-0000-4000-8000-000000000001';
let app: INestApplication;
let base: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [PublicApiController],
    providers: [
      PublicApiService,
      { provide: PrismaService, useValue: {} },
      { provide: ConfigService, useValue: { get: () => undefined } },
      { provide: ProjectsService, useValue: {} },
      { provide: RealtimeDataService, useValue: { publishChange: jest.fn() } },
    ],
  })
    .overrideGuard(ApiKeyGuard)
    .useValue({
      canActivate: (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        req.apiKeyPayload = { projectId: PROJECT, role: 'service', dbRole: 'service_role', jwtClaims: undefined };
        req.supabaseCompat = isSupabaseCompat(req.headers);
        return true;
      },
    })
    .overrideGuard(DataApiGuard)
    .useValue({ canActivate: () => true })
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as any).port}/api/rest/v1`;
  const service = moduleRef.get(PublicApiService);
  clearInterval((service as any).poolCleanupTimer);
  jest.spyOn(service as any, 'runRlsTransaction').mockImplementation((_p: any, _c: any, fn: any) => fn(client));
  jest.spyOn((service as any).schemaCache, 'get').mockImplementation(async () => fixtureSchema().schema);
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  rows = [{ id: 1, title: 'a' }];
  statements.length = 0;
});

const COMPAT = { 'x-client-info': 'postgrest-js/1.0.0', 'x-supabase-api-version': '2024-01-01' };
const dialects: Array<[string, Record<string, string>]> = [
  ['basefyio SDK', {}],
  ['PostgREST client', COMPAT],
];

describe.each(dialects)('%s', (_name, extra) => {
  const h = (more: Record<string, string> = {}) => ({ apikey: 'k', ...extra, ...more });
  const read = async (path = '/posts?id=eq.1') => {
    const res = await fetch(`${base}${path}`, { headers: h() });
    return { res, etag: res.headers.get('etag') };
  };

  it('answers 304 to a GET whose If-None-Match is the current ETag, and 200 once the rows change', async () => {
    const { etag } = await read();
    expect(etag).toBeTruthy();
    const again = await fetch(`${base}/posts?id=eq.1`, { headers: h({ 'if-none-match': etag! }) });
    expect(again.status).toBe(304);
    rows = [{ id: 1, title: 'changed' }];
    const changed = await fetch(`${base}/posts?id=eq.1`, { headers: h({ 'if-none-match': etag! }) });
    expect(changed.status).toBe(200);
  });

  it('PATCH with the current ETag in If-Match is written', async () => {
    const { etag } = await read();
    statements.length = 0;
    const res = await fetch(`${base}/posts?id=eq.1`, {
      method: 'PATCH',
      headers: h({ 'if-match': etag!, 'content-type': 'application/json' }),
      body: JSON.stringify({ title: 'b' }),
    });
    expect(res.status).toBeLessThan(300);
    expect(writes()).toHaveLength(1);
  });

  it('PATCH with a stale ETag answers 412 and writes nothing', async () => {
    const { etag } = await read();
    rows = [{ id: 1, title: 'changed by someone else' }];
    statements.length = 0;
    const res = await fetch(`${base}/posts?id=eq.1`, {
      method: 'PATCH',
      headers: h({ 'if-match': etag!, 'content-type': 'application/json' }),
      body: JSON.stringify({ title: 'b' }),
    });
    expect(res.status).toBe(412);
    expect(writes()).toHaveLength(0);
  });

  it('DELETE with a stale ETag answers 412 and deletes nothing; with the current one it deletes', async () => {
    const { etag } = await read();
    statements.length = 0;
    const ok = await fetch(`${base}/posts?id=eq.1`, { method: 'DELETE', headers: h({ 'if-match': etag! }) });
    expect(ok.status).toBeLessThan(300);
    expect(writes()).toHaveLength(1);
    statements.length = 0;
    rows = [{ id: 1, title: 'moved on' }];
    const stale = await fetch(`${base}/posts?id=eq.1`, { method: 'DELETE', headers: h({ 'if-match': etag! }) });
    expect(stale.status).toBe(412);
    expect(writes()).toHaveLength(0);
  });

  it('requests without If-Match (or with *) behave as before: no pre-read, the write runs', async () => {
    statements.length = 0;
    const plain = await fetch(`${base}/posts?id=eq.1`, {
      method: 'PATCH',
      headers: h({ 'content-type': 'application/json' }),
      body: JSON.stringify({ title: 'b' }),
    });
    expect(plain.status).toBeLessThan(300);
    expect(statements.filter((s) => /^\s*SELECT/i.test(s) && !/pg_catalog\.pg_attribute/.test(s))).toHaveLength(0);
    const star = await fetch(`${base}/posts?id=eq.1`, {
      method: 'PATCH',
      headers: h({ 'if-match': '*', 'content-type': 'application/json' }),
      body: JSON.stringify({ title: 'b' }),
    });
    expect(star.status).toBeLessThan(300);
  });
});

describe('If-Match parsing', () => {
  it('ignores an absent, empty or * header and splits a list', () => {
    expect(parseIfMatchTags(undefined)).toBeNull();
    expect(parseIfMatchTags('')).toBeNull();
    expect(parseIfMatchTags('*')).toBeNull();
    expect(parseIfMatchTags('W/"a", "b"')).toEqual(['W/"a"', '"b"']);
  });

  it('compares weakly', () => {
    expect(ifMatchSatisfied(['W/"a"'], ['"a"'])).toBe(true);
    expect(ifMatchSatisfied(['"x"'], ['W/"a"', null])).toBe(false);
  });
});
