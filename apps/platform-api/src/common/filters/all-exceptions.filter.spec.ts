import { ConflictException, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

function answer(exception: unknown, sent: Partial<{ headersSent: boolean; writableEnded: boolean }> = {}, method = 'GET') {
  const res: any = { headersSent: false, writableEnded: false, ...sent, setHeader: jest.fn(), destroy: jest.fn(), json: jest.fn() };
  res.status = jest.fn(() => res);
  new AllExceptionsFilter().catch(exception, { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ method }) }) } as any);
  return { res, status: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0] };
}
const prismaError = (code: string | undefined, message = 'Invalid `prisma.flow.update()` invocation: secret_table') =>
  Object.assign(new Error(message), { name: code ? 'PrismaClientKnownRequestError' : 'PrismaClientUnknownRequestError', code });

describe('AllExceptionsFilter', () => {
  it.each([
    [prismaError('P2002'), 409, 'already_exists'],
    [prismaError('P2025'), 404, 'not_found'],
    [prismaError(undefined, 'invalid byte sequence for encoding "UTF8": 0x00'), 400, 'invalid_text'],
  ])('answers a database refusal by its meaning, without its text', (err, status, code) => {
    const a = answer(err);
    expect(a.status).toBe(status);
    expect(a.body).toMatchObject({ statusCode: status, code });
    expect(JSON.stringify(a.body)).not.toMatch(/prisma|secret_table|0x00/);
  });

  it('keeps every other failure a plain 500', () => {
    for (const err of [prismaError('P2010'), new Error('boom'), Object.assign(new Error('x'), { code: 'P2002' }), 'text']) {
      expect(answer(err)).toMatchObject({ status: 500, body: { message: 'Internal server error' } });
    }
  });

  it('answers 503 while the database is away; only a read is told when to come back', () => {
    for (const err of [prismaError('P1001'), Object.assign(new Error('shutting down'), { code: '57P01' }), new Error('Connection terminated unexpectedly')]) {
      const read = answer(err);
      expect(read).toMatchObject({ status: 503, body: { code: 'database_unavailable' } });
      expect(read.res.setHeader).toHaveBeenCalledWith('Retry-After', '5');
      const write = answer(err, {}, 'POST');
      expect(write).toMatchObject({ status: 503, body: { message: expect.stringMatching(/Check whether the change was saved/) } });
      expect(write.res.setHeader).not.toHaveBeenCalled();
      expect(JSON.stringify([read.body, write.body])).not.toMatch(/prisma|secret_table|terminated|shutting/);
    }
  });

  it('keeps what a handler chose to say', () => {
    expect(answer(new ConflictException({ code: 'busy', message: 'Try later' })).body).toMatchObject({ statusCode: 409, code: 'busy', message: 'Try later' });
  });

  it('cuts an answer that had already started, and leaves a finished one alone', () => {
    const started = answer(new Error('read failed'), { headersSent: true });
    expect(started.res.destroy).toHaveBeenCalled();
    expect(started.res.status).not.toHaveBeenCalled();
    expect(answer(new Error('late'), { headersSent: true, writableEnded: true }).res.destroy).not.toHaveBeenCalled();
  });
});
