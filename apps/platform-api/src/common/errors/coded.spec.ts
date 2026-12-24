import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { MobileExceptionFilter } from '../../modules/mobile/mobile-exception.filter';
import { PostgrestCompatFilter } from '../../modules/projects/postgrest/compat.filter';
import { GoTrueExceptionFilter } from '../../modules/projects/supabase-auth-compat.filter';
import { mapPgError } from '../../modules/projects/pg-error.util';
import { coded, codedBody, hasDashboardCode } from './coded';

jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

function answer(filter: { catch(e: any, host: any): unknown }, exception: unknown, supabaseCompat = true) {
  const res: any = { headersSent: false, setHeader: jest.fn(), json: jest.fn(), send: jest.fn() };
  res.status = jest.fn(() => res);
  res.type = jest.fn(() => res);
  const req = { method: 'GET', headers: {}, supabaseCompat, url: '/x', originalUrl: '/x' };
  filter.catch(exception, { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) });
  // What goes over the wire, without the moment of the answer.
  const { timestamp: _moment, ...body } = JSON.parse(JSON.stringify((res.json.mock.calls[0] ?? res.send.mock.calls[0])[0]));
  return body;
}

const refusal = () => new NotFoundException(coded('TABLE_NOT_FOUND', 'Table "orders" not found', { table: 'orders' }));

describe('coded', () => {
  it('reaches the dashboard as code and details, with the English text as it was', () => {
    expect(answer(new AllExceptionsFilter(), refusal())).toMatchObject({
      statusCode: 404,
      message: 'Table "orders" not found',
      code: 'TABLE_NOT_FOUND',
      details: { table: 'orders' },
    });
    expect(refusal().message).toBe('Table "orders" not found');
  });

  it.each([
    ['mobile apps', new MobileExceptionFilter()],
    ['PostgREST clients', new PostgrestCompatFilter()],
    ['Supabase Auth clients', new GoTrueExceptionFilter()],
  ])('changes nothing for %s, who know codes of their own', (_name, filter) => {
    const plain = answer(filter, new NotFoundException('Table "orders" not found'));
    const now = answer(filter, refusal());
    expect(now).toEqual(plain);
  });

  it('changes nothing for a plain client of the REST API either', () => {
    const plain = answer(new PostgrestCompatFilter(), new NotFoundException('Table "orders" not found'), false);
    expect(answer(new PostgrestCompatFilter(), refusal(), false)).toEqual(plain);
    expect(Object.keys(plain).sort()).toEqual(['message', 'statusCode']);
  });

  it('leaves the code of an answer that is published for apps alone', () => {
    const own = new ConflictException({ code: 'device_taken', message: 'Taken' });
    expect(hasDashboardCode(own.getResponse())).toBe(false);
    expect(answer(new MobileExceptionFilter(), own)).toMatchObject({ code: 'device_taken' });
  });

  it('keeps the other fields of a body', () => {
    const body = codedBody(coded('LIMIT', 'Full', { max: 3 }), { statusCode: 402, resource: 'tables' });
    expect(body).toEqual({ statusCode: 402, resource: 'tables', code: 'LIMIT', message: 'Full', details: { max: 3 } });
    expect(hasDashboardCode(body)).toBe(true);
    expect(codedBody('Full', { statusCode: 402 })).toEqual({ statusCode: 402, message: 'Full' });
  });
});

describe('a refusal of the database', () => {
  it.each([
    [{ code: '23502', column: 'email' }, 'ROW_COLUMN_NOT_NULL', 'Column "email" cannot be null', { column: 'email' }],
    [{ code: '23505', detail: 'Key (id)=(1) already exists.' }, 'ROW_DUPLICATE_VALUE', 'Key (id)=(1) already exists.', { reason: 'Key (id)=(1) already exists.' }],
    [{ code: '23505' }, 'ROW_DUPLICATE', 'A record with these values already exists', undefined],
  ])('%j', (err, code, message, details) => {
    const out = mapPgError(err) as BadRequestException;
    expect(out.message).toBe(message);
    expect(out.getResponse()).toEqual({ code, message, ...(details ? { details } : {}) });
  });

  it('shows the text of a function of the project as its author wrote it', () => {
    expect((mapPgError({ code: 'P0001', message: 'not enough coins' }) as BadRequestException).getResponse()).not.toHaveProperty('code');
  });
});
