import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AgentController } from '../../modules/agent/agent.controller';
import { AgentCreationController } from '../../modules/agent/agent-creation.controller';
import { RagController } from '../../modules/rag/rag.controller';
import { MissingTablesInterceptor } from './missing-tables.interceptor';

const run = (result: any) =>
  lastValueFrom(new MissingTablesInterceptor().intercept({ getClass: () => class X {} } as any, { handle: () => result }));

describe('MissingTablesInterceptor', () => {
  it('answers 503 with a code when the table does not exist, and never names the table', async () => {
    const wrapped = Object.assign(new Error('Failed query: select from "agents"'), { cause: { code: '42P01' } });
    for (const e of [wrapped, { code: '42P01' }]) {
      const err: any = await run(throwError(() => e)).catch((x) => x);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(err.getResponse()).toEqual({
        code: 'FEATURE_NOT_AVAILABLE',
        message: 'This feature is not available on this server yet.',
      });
    }
  });

  it('leaves answers and every other error alone', async () => {
    await expect(run(of({ ok: 1 }))).resolves.toEqual({ ok: 1 });
    const missing = new NotFoundException('Agent not found');
    await expect(run(throwError(() => missing))).rejects.toBe(missing);
    const broken = { cause: { code: '08006' } };
    await expect(run(throwError(() => broken))).rejects.toBe(broken);
  });

  it.each([AgentController, AgentCreationController, RagController])('is on %p', (controller) => {
    expect(Reflect.getMetadata(INTERCEPTORS_METADATA, controller)).toContain(MissingTablesInterceptor);
  });
});
