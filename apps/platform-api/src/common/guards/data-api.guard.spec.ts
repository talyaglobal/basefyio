import { ForbiddenException } from '@nestjs/common';
import { DataApiGuard, DATA_API_DISABLED } from './data-api.guard';

function context(req: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => req }) } as any;
}

function guard(rows: Record<string, boolean>) {
  const prisma = {
    project: {
      findUnique: jest.fn(async ({ where }: any) => (where.id in rows ? { dataApiEnabled: rows[where.id] } : null)),
    },
  };
  return new DataApiGuard(prisma as any);
}

describe('DataApiGuard', () => {
  it('admits a project with the Data API on (every existing project)', async () => {
    await expect(guard({ on: true }).canActivate(context({ apiKeyPayload: { projectId: 'on' } }))).resolves.toBe(true);
  });

  it('answers 403 for a project that turned the Data API off', async () => {
    await expect(guard({ off: false }).canActivate(context({ apiKeyPayload: { projectId: 'off' } }))).rejects.toThrow(
      new ForbiddenException(DATA_API_DISABLED),
    );
  });

  it('refuses a request no key has named a project for', async () => {
    await expect(guard({}).canActivate(context({}))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('leaves the exposed REST schemas on the request, empty when none are set (#264)', async () => {
    const prisma = {
      project: {
        findUnique: jest.fn(async ({ where, select }: any) => {
          expect(select).toEqual({ dataApiEnabled: true, restExposedSchemas: true, modules: true });
          return where.id === 'x' ? { dataApiEnabled: true, restExposedSchemas: ['r6s'] } : { dataApiEnabled: true };
        }),
      },
    };
    const g = new DataApiGuard(prisma as any);
    const withSchemas: Record<string, unknown> = { apiKeyPayload: { projectId: 'x' } };
    await g.canActivate(context(withSchemas));
    expect(withSchemas.restExposedSchemas).toEqual(['r6s']);
    const plain: Record<string, unknown> = { apiKeyPayload: { projectId: 'y' } };
    await g.canActivate(context(plain));
    expect(plain.restExposedSchemas).toEqual([]);
  });

  it('passes the PostgREST value-format switch on, off unless the project set it (#442)', async () => {
    const prisma = {
      project: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'on'
            ? { dataApiEnabled: true, modules: { restPostgrestTypes: true } }
            : { dataApiEnabled: true, modules: where.id === 'str' ? { restPostgrestTypes: 'yes' } : {} },
        ),
      },
    };
    const g = new DataApiGuard(prisma as any);
    for (const [id, want] of [['on', true], ['off', false], ['str', false]] as const) {
      const req: Record<string, unknown> = { apiKeyPayload: { projectId: id } };
      await g.canActivate(context(req));
      expect(req.restPostgrestTypes).toBe(want);
    }
    // From the key guard's copy of the row, without a second read.
    const req: Record<string, unknown> = {
      apiKeyPayload: { projectId: 'k' },
      apiKeyProject: { id: 'k', dataApiEnabled: true, restExposedSchemas: [], restPostgrestTypes: true },
    };
    await g.canActivate(context(req));
    expect(req.restPostgrestTypes).toBe(true);
    expect(prisma.project.findUnique).toHaveBeenCalledTimes(3);
  });

  it('passes the CSV formula protection on, off unless the project set it (#622)', async () => {
    const prisma = {
      project: {
        findUnique: jest.fn(async ({ where }: any) => ({
          dataApiEnabled: true,
          modules: where.id === 'on' ? { restCsvFormulaGuard: true } : {},
        })),
      },
    };
    const g = new DataApiGuard(prisma as any);
    for (const [id, want] of [['on', true], ['off', false]] as const) {
      const req: Record<string, unknown> = { apiKeyPayload: { projectId: id } };
      await g.canActivate(context(req));
      expect(req.restCsvFormulaGuard).toBe(want);
    }
    const req: Record<string, unknown> = {
      apiKeyPayload: { projectId: 'k' },
      apiKeyProject: { id: 'k', dataApiEnabled: true, restExposedSchemas: [], restCsvFormulaGuard: true },
    };
    await g.canActivate(context(req));
    expect(req.restCsvFormulaGuard).toBe(true);
  });
});
