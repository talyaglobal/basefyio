// These cases test endpoint and key handling against a mocked fetch with hostnames that do not
// resolve here; the address guard for project endpoints has its own spec
// (provider-http.address-guard.spec.ts), so it is off for this file.
process.env.EMBEDDING_BASEURL_GUARD = 'off';

const embeddingsCreate = jest.fn();

jest.mock('openai', () => {
  class APIError extends Error {
    constructor(
      readonly status: number | undefined,
      message: string,
    ) {
      super(message);
    }
  }
  const OpenAI = jest.fn().mockImplementation(() => ({
    embeddings: { create: embeddingsCreate },
  }));
  (OpenAI as any).APIError = APIError;
  return { __esModule: true, default: OpenAI };
});

const poolQuery = jest.fn();
const clientQuery = jest.fn();
jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: jest.fn() }),
    end: jest.fn(),
  })),
}));

jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import OpenAI from 'openai';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { TenantEmbeddingService } from './tenant-embedding.service';
import { EmbeddingProviderService } from '../embedding/providers/embedding-provider.service';
import { ProjectEmbeddingService } from '../embedding/project-embedding.service';
import { embeddingPlanRequiredError } from '../entitlement/entitlement.service';
import { EmbeddingProviderError } from '../embedding/providers/embedding-provider';

const fetchMock = jest.fn();

interface ProjectFixture {
  id: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  dbPassword: string;
  dbName: string;
  pgvectorEnabled: boolean;
  pgvectorEnabledAt: Date | null;
  embeddingApiKey: string | null;
  embeddingProvider: string | null;
  embeddingModel: string | null;
  embeddingBaseUrl: string | null;
  embeddingReembedState: unknown;
  teamId: string;
}

const project: ProjectFixture = {
  id: 'p1',
  dbHost: 'h',
  dbPort: 5432,
  dbUser: 'u',
  dbPassword: 'pw',
  dbName: 'kb_p1',
  pgvectorEnabled: true,
  pgvectorEnabledAt: new Date(0),
  embeddingApiKey: null,
  embeddingProvider: null,
  embeddingModel: null,
  embeddingBaseUrl: null,
  embeddingReembedState: null,
  teamId: 't1',
};

function service(
  overrides: Partial<ProjectFixture> = {},
  opts: { config?: Record<string, unknown>; planAllowed?: boolean } = {},
) {
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({ ...project, ...overrides }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const values: Record<string, unknown> = { 'openai.apiKey': 'sk-platform', ...(opts.config ?? {}) };
  const config = { get: (k: string) => values[k] };
  const providers = new EmbeddingProviderService(config as any);
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const budget = {
    assertWithinBudget: jest.fn(async () => undefined),
    record: jest.fn(async () => undefined),
    limit: jest.fn(() => 1_000_000),
    used: jest.fn(async () => 0),
  };
  const entitlements = {
    assertTeamCanUsePlatformEmbeddings: jest.fn(async () => {
      if (opts.planAllowed === false) throw embeddingPlanRequiredError();
    }),
    teamCanUsePlatformEmbeddings: jest.fn(async () => opts.planAllowed !== false),
  };
  const projectEmbedding = new ProjectEmbeddingService(providers, budget as any, prisma as any, entitlements as any);
  jest.spyOn((projectEmbedding as any).logger, 'error').mockImplementation(() => undefined);
  const svc = new TenantEmbeddingService(prisma as any, config as any, providers, queue as any, projectEmbedding);
  const logger = (svc as any).logger;
  jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  return Object.assign(svc, { prismaMock: prisma, queueMock: queue, providersMock: providers, budgetMock: budget, entitlementsMock: entitlements });
}

function embedResponse(n: number, dims = 2) {
  return {
    data: Array.from({ length: n }, (_, i) => ({
      index: i,
      embedding: Array.from({ length: dims }, () => i),
    })),
    usage: { total_tokens: n * 10 },
  };
}

function ollamaResponse(n: number, dims: number) {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        embeddings: Array.from({ length: n }, () => Array.from({ length: dims }, (_, i) => i)),
        prompt_eval_count: n * 3,
      }),
  } as unknown as Response;
}

/** Answers the catalog, count and page queries the service runs; everything else returns no rows. */
function storeWith(opts: { vectors: number; tokens?: number; dims?: number }) {
  const ids = Array.from({ length: opts.vectors }, (_, i) => `id-${String(i).padStart(5, '0')}`);
  return async (sql: string, params?: unknown[]) => {
    if (sql.includes('format_type')) return { rows: [{ type: `vector(${opts.dims ?? 1536})` }] };
    if (sql.includes('SELECT (SELECT COUNT(*)')) {
      return { rows: [{ n: String(opts.vectors), tokens: String(opts.tokens ?? opts.vectors * 10) }] };
    }
    if (sql.includes('COUNT(*) AS count FROM kb_embeddings_store')) return { rows: [{ count: String(opts.vectors) }] };
    if (sql.includes('COUNT(*) AS count FROM kb_embeddings')) return { rows: [{ count: String(opts.vectors) }] };
    if (sql.includes('SELECT e.id, e.content')) {
      const limit = Number(params![params!.length - 1]);
      const cursor = params!.length === 2 ? String(params![0]) : null;
      const rows = ids
        .filter((id) => (cursor ? id > cursor : true))
        .slice(0, limit)
        .map((id) => ({ id, content: `content of ${id}` }));
      return { rows };
    }
    return { rows: [] };
  };
}

const responseCode = (err: any) => (err instanceof HttpException ? (err.getResponse() as any).code : undefined);

beforeEach(() => {
  embeddingsCreate.mockReset();
  poolQuery.mockReset();
  clientQuery.mockReset();
  fetchMock.mockReset();
  (global as any).fetch = fetchMock;
  // INSERT ... RETURNING echoes the row back; other statements return nothing.
  clientQuery.mockImplementation(async (sql: string, params?: unknown[]) =>
    sql.includes('INSERT INTO kb_embeddings (')
      ? {
          rows: [
            {
              id: `id-${params![0]}`,
              content_hash: params![0],
              namespace: params![1],
              content: params![2],
              metadata: params![3],
              token_count: params![4],
              created_at: new Date(0),
            },
          ],
        }
      : { rows: [] },
  );
});

describe('TenantEmbeddingService.storeBatch', () => {
  it('embeds only new items, once per duplicate, and returns results in input order', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(2));

    const out = await service().storeBatch('p1', [
      { content: 'a', namespace: 'ns' },
      { content: 'b', namespace: 'ns' },
      { content: 'a', namespace: 'ns' },
    ]);

    expect(embeddingsCreate).toHaveBeenCalledTimes(1);
    expect(embeddingsCreate.mock.calls[0][0].input).toEqual(['a', 'b']);
    expect(out.map((r) => r.content)).toEqual(['a', 'b', 'a']);
    expect(out[0].id).toBe(out[2].id);
    expect(clientQuery.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(2);
  });

  it('returns stored items without calling the provider', async () => {
    poolQuery.mockImplementation(async (_sql: string, params: string[][]) => ({
      rows: [
        {
          id: 'existing',
          content_hash: params[0][0],
          namespace: 'ns',
          content: 'a',
          metadata: null,
          token_count: 3,
          created_at: new Date(0),
        },
      ],
    }));

    const [rec] = await service().storeBatch('p1', [{ content: 'a', namespace: 'ns' }]);

    expect(rec.id).toBe('existing');
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('batches provider calls at 100 inputs', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockImplementation(async ({ input }: { input: string[] }) =>
      embedResponse(input.length),
    );

    await service().storeBatch(
      'p1',
      Array.from({ length: 250 }, (_, i) => ({ content: `c${i}` })),
    );

    expect(embeddingsCreate.mock.calls.map(([arg]) => arg.input.length)).toEqual([100, 100, 50]);
  });

  it('rolls back when the vector insert fails', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(1));
    const base = clientQuery.getMockImplementation()!;
    clientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('kb_embeddings_store')) throw new Error('vector dim mismatch');
      return base(sql, params);
    });

    await expect(service().storeBatch('p1', [{ content: 'a' }])).rejects.toThrow('vector dim mismatch');
    expect(clientQuery.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
  });

  it('rejects items without content', async () => {
    await expect(service().storeBatch('p1', [{ content: '' }])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service().storeBatch('p1', undefined as any)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores documents zero-padded to the store width and searches with the query intent', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0, dims: 4 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 2));
    const svc = service();
    const embedSpy = jest.spyOn(svc.providersMock, 'embed');

    await svc.storeBatch('p1', [{ content: 'a' }]);
    await svc.search('p1', { query: 'q' });

    expect(embedSpy.mock.calls[0][2]).toMatchObject({ intent: 'document', targetDimensions: 4 });
    expect(embedSpy.mock.calls[1][2]).toMatchObject({ intent: 'query', targetDimensions: 4 });
    const storeInsert = clientQuery.mock.calls.find(([sql]) => sql.includes('kb_embeddings_store'));
    expect(storeInsert![1][1]).toBe('[0,0,0,0]'); // 2 native dims padded to 4
  });

  it('refuses writes when no key is configured, naming the env var', async () => {
    const svc = service({}, { config: { 'openai.apiKey': '' } });
    await expect(svc.storeBatch('p1', [{ content: 'a' }])).rejects.toThrow(
      'No OpenAI API key configured. Set a per-project key or the platform OPENAI_API_KEY.',
    );
  });
});

describe('provider errors', () => {
  const APIError = (OpenAI as any).APIError;

  beforeEach(() => poolQuery.mockResolvedValue({ rows: [] }));

  it.each([
    [401, BadGatewayException, 'rejected the API key'],
    [429, HttpException, 'quota'],
    [400, BadRequestException, 'rejected the input'],
    [500, BadGatewayException, 'HTTP 500'],
    [undefined, BadGatewayException, 'Could not reach'],
  ])('maps OpenAI %s to a descriptive HTTP error', async (status, type, message) => {
    embeddingsCreate.mockRejectedValue(new APIError(status, 'upstream'));
    const svc = service();

    const err = await svc.search('p1', { query: 'q' }).catch((e) => e);

    expect(err).toBeInstanceOf(type);
    expect(err.message).toContain(message);
  });

  it('search rejects an empty query before calling the provider', async () => {
    await expect(service().search('p1', { query: '' })).rejects.toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });
});

describe('TenantEmbeddingService.setProvider', () => {
  describe('the project key follows the vendor (#24)', () => {
    const probed = (svc: ReturnType<typeof service>) =>
      jest.spyOn(svc.providersMock, 'probe').mockResolvedValue({ dimensions: 1536, model: 'm' });

    beforeEach(() => poolQuery.mockImplementation(storeWith({ vectors: 0 })));

    it('drops the old vendor key on a vendor switch and says so', async () => {
      const svc = service({ embeddingApiKey: 'sk-old' }, { config: { 'embedding.cohere.apiKey': 'co-platform' } });
      const probe = probed(svc);
      const res = await svc.setProvider('p1', { provider: 'cohere' });
      expect(probe.mock.calls[0][0].config.apiKey).toBe('co-platform');
      expect(probe.mock.calls[0][1]).toEqual({ fresh: true });
      expect(svc.prismaMock.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ embeddingProvider: 'cohere', embeddingApiKey: null }) }),
      );
      expect(res.keyCleared).toBe(true);
    });

    it('tries and saves the new vendor key sent with the switch', async () => {
      const svc = service({ embeddingApiKey: 'sk-old' });
      const probe = probed(svc);
      const res = await svc.setProvider('p1', { provider: 'cohere', apiKey: '  co-new  ' });
      expect(probe.mock.calls[0][0].config.apiKey).toBe('co-new');
      expect(svc.prismaMock.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ embeddingProvider: 'cohere', embeddingApiKey: 'co-new' }) }),
      );
      expect(res.keyCleared).toBe(false);
    });

    it('keeps the key when only the model changes', async () => {
      const svc = service({ embeddingApiKey: 'sk-old' });
      const probe = probed(svc);
      await svc.setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large' });
      expect(probe.mock.calls[0][0].config.apiKey).toBe('sk-old');
      expect(svc.prismaMock.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ embeddingApiKey: 'sk-old' }) }),
      );
    });

    it('stores nothing when the provider refuses the key sent with the switch', async () => {
      const svc = service({ embeddingApiKey: 'sk-old' });
      jest.spyOn(svc.providersMock, 'probe').mockRejectedValue(
        new EmbeddingProviderError('cohere', 401, 'auth' as any, 'invalid api token'),
      );
      await expect(svc.setProvider('p1', { provider: 'cohere', apiKey: 'fake' })).rejects.toBeInstanceOf(BadRequestException);
      expect(svc.prismaMock.project.update).not.toHaveBeenCalled();
    });

    it('refuses an empty key string', async () => {
      const svc = service();
      await expect(svc.setProvider('p1', { provider: 'openai', apiKey: '  ' })).rejects.toThrow(/must not be empty/);
    });
  });

  it('refuses a model wider than the store', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 5 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 2048));

    const err = await service()
      .setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large' })
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(responseCode(err)).toBe('EMBEDDING_DIMENSION_TOO_LARGE');
    expect(err.message).toContain('2048');
    expect(err.message).toContain('1536');
  });

  it('refuses a model change while vectors exist unless the re-embed is confirmed', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 5, tokens: 500 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    const svc = service();

    const err = await svc.setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large' }).catch((e) => e);

    expect(responseCode(err)).toBe('EMBEDDING_MODEL_CHANGE_REQUIRES_REEMBED');
    expect(err.message).toContain('5 vector(s)');
    expect(err.message).toContain('500 tokens');
    expect(err.message).toContain('text-embedding-3-small');
    expect(err.message).toContain('text-embedding-3-large');
    expect(svc.prismaMock.project.update).not.toHaveBeenCalled();
  });

  it('switches and queues the re-embed when confirmed', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 5 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    const svc = service();

    const res = await svc.setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large', reembed: true });

    expect(svc.prismaMock.project.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { embeddingProvider: 'openai', embeddingModel: 'text-embedding-3-large', embeddingBaseUrl: null, embeddingApiKey: null },
      }),
    );
    expect(svc.queueMock.add).toHaveBeenCalledWith(
      'reembed',
      { projectId: 'p1' },
      expect.objectContaining({ jobId: 'reembed-p1', attempts: 1 }),
    );
    expect(res).toMatchObject({ provider: 'openai', model: 'text-embedding-3-large', dimensions: 1536, storedDimensions: 1536, padded: false });
    expect(res.reembed).toEqual({ queued: true, total: 5 });
  });

  it('switches an empty store without a job, and clears the override on null', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    const svc = service();

    const res = await svc.setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large' });
    expect(res.reembed).toEqual({ queued: false, total: 0 });
    expect(svc.queueMock.add).not.toHaveBeenCalled();

    const back = service({ embeddingProvider: 'openai', embeddingModel: 'text-embedding-3-large' });
    await back.setProvider('p1', { provider: null });
    expect(back.prismaMock.project.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { embeddingProvider: null, embeddingModel: null, embeddingBaseUrl: null, embeddingApiKey: null } }),
    );
  });

  it('refuses the re-embed above EMBEDDING_REEMBED_MAX_ROWS', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 11 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    const svc = service({}, { config: { 'embedding.reembedMaxRows': '10' } });

    const err = await svc
      .setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large', reembed: true })
      .catch((e) => e);

    expect(responseCode(err)).toBe('EMBEDDING_REEMBED_TOO_LARGE');
    expect(err.message).toContain('EMBEDDING_REEMBED_MAX_ROWS');
    expect(svc.prismaMock.project.update).not.toHaveBeenCalled();
  });

  it('blocks private or plain-http project endpoints unless the operator allows them', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    const svc = service();

    for (const baseUrl of ['http://10.0.0.5:11434', 'https://keycloak:8080', 'http://ollama.example.com']) {
      const err = await svc.setProvider('p1', { provider: 'ollama', baseUrl }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toContain('not allowed');
      expect(err.message).not.toContain('EMBEDDING_');
    }
    await expect(
      svc.setProvider('p1', { provider: 'ollama', baseUrl: 'https://user:pw@ollama.example.com' }),
    ).rejects.toThrow(/credentials/);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(ollamaResponse(1, 768));
    const allowed = service({}, { config: { 'embedding.allowPrivateBaseUrl': true } });
    const res = await allowed.setProvider('p1', { provider: 'ollama', baseUrl: 'http://10.0.0.5:11434' });

    expect(fetchMock.mock.calls[0][0]).toBe('http://10.0.0.5:11434/api/embed');
    expect(res).toMatchObject({ provider: 'ollama', model: 'nomic-embed-text', dimensions: 768, storedDimensions: 1536, padded: true });
    expect(allowed.prismaMock.project.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { embeddingProvider: 'ollama', embeddingModel: null, embeddingBaseUrl: 'http://10.0.0.5:11434', embeddingApiKey: null },
      }),
    );
  });

  it('turns a failed probe (bad key) into a 400 with the provider message', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    embeddingsCreate.mockRejectedValue(new (OpenAI as any).APIError(401, 'Incorrect API key'));

    const err = await service().setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large' }).catch((e) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toContain('OpenAI did not accept this configuration');
    expect(err.message).toContain('Incorrect API key');
  });

  it('never runs DDL on the vector store', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 3 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    await service().setProvider('p1', { provider: 'openai', model: 'text-embedding-3-large', reembed: true });
    const sqls = [...poolQuery.mock.calls, ...clientQuery.mock.calls].map(([sql]) => String(sql));
    expect(sqls.some((s) => /ALTER\s|CREATE INDEX|DROP\s/i.test(s))).toBe(false);
  });

  it('validates the inputs before touching anything', async () => {
    const svc = service();
    await expect(svc.setProvider('p1', { provider: 'acme' as any })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setProvider('p1', { provider: 'openai', model: 'bad model name!' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setProvider('p1', { provider: null, model: 'x' })).rejects.toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe('TenantEmbeddingService disclosure and status', () => {
  it('discloses OpenAI in the US by default and never leaks the key', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 2 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));

    const d = await service().getDisclosure('p1');

    expect(d.provider).toMatchObject({
      id: 'openai',
      model: 'text-embedding-3-small',
      dimensions: 1536,
      storedDimensions: 1536,
      padded: false,
      keySource: 'platform',
      endpointHost: 'api.openai.com',
    });
    expect(d.dataRegion).toEqual({ code: 'US', label: 'United States' });
    expect(d.storage.region).toEqual({ code: null, label: 'not specified' });
    expect(d.configSource).toBe('platform');
    expect(d.status).toBe('ok');
    expect(d.processing.policyUrl).toMatch(/^https:\/\//);
    expect(JSON.stringify(d)).not.toContain('sk-platform');
  });

  it('discloses a self-hosted Ollama with the operator region and padding', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 2 }));
    fetchMock.mockResolvedValue(ollamaResponse(1, 768));

    const d = await service(
      { embeddingProvider: 'ollama' },
      { config: { 'embedding.hostRegion': 'DE', 'embedding.ollama.baseUrl': 'http://ollama:11434' } },
    ).getDisclosure('p1');

    expect(d.provider).toMatchObject({ id: 'ollama', dimensions: 768, storedDimensions: 1536, padded: true, selfHosted: true, requiresApiKey: false });
    expect(d.dataRegion.code).toBe('DE');
    expect(d.dataRegion.label).toContain('Self-hosted on this server');
    expect(d.dataRegion.label).toContain('Germany');
    expect(d.storage.region).toEqual({ code: 'DE', label: 'Germany' });
    expect(d.configSource).toBe('project');
  });

  it('names the customer endpoint for a remote Ollama and reports a missing key', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    fetchMock.mockResolvedValue(ollamaResponse(1, 768));

    const remote = await service({ embeddingProvider: 'ollama', embeddingBaseUrl: 'https://ollama.customer.example' }).getDisclosure('p1');
    expect(remote.dataRegion.code).toBeNull();
    expect(remote.dataRegion.label).toContain('ollama.customer.example');

    const noKey = await service({ embeddingProvider: 'cohere' }).getDisclosure('p1');
    expect(noKey.status).toBe('no_api_key');
    expect(noKey.statusMessage).toContain('COHERE_API_KEY');
    expect(noKey.provider.keySource).toBe('none');
    expect(noKey.provider.dimensions).toBeNull();
  });

  it('extends the status with provider, model, region and re-embed state', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 2 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 1536));
    const state = { status: 'RUNNING', done: 1, total: 2, model: 'x', updatedAt: new Date().toISOString() };

    const s = await service({ embeddingReembedState: state }).getStatus('p1');

    expect(s).toMatchObject({
      pgvectorEnabled: true,
      hasApiKey: true,
      embeddingCount: 2,
      provider: 'openai',
      providerName: 'OpenAI',
      model: 'text-embedding-3-small',
      modelTag: 'text-embedding-3-small',
      configSource: 'platform',
      keySource: 'platform',
      requiresApiKey: true,
      dimensions: 1536,
      storedDimensions: 1536,
      padded: false,
      dataRegion: { code: 'US', label: 'United States' },
    });
    expect(s.reembed).toEqual(state);

    const ollama = await service({ embeddingProvider: 'ollama' }).getStatus('p1');
    expect(ollama.requiresApiKey).toBe(false);
    expect(ollama.hasApiKey).toBe(true);
  });

  it('lists the catalogue with platform key availability and no key values', () => {
    const cat = service({}, { config: { 'embedding.cohere.apiKey': 'co', 'embedding.hostRegion': 'DE' } }).getProviderCatalogue();
    expect(cat.platformProvider).toBe('openai');
    expect(cat.platformModel).toBe('text-embedding-3-small');
    expect(cat.hostRegion).toEqual({ code: 'DE', label: 'Germany' });
    expect(cat.providers.map((p) => p.id)).toEqual(['openai', 'ollama', 'cohere', 'openrouter', 'google', 'voyage', 'mistral']);
    expect(cat.providers.find((p) => p.id === 'cohere')).toMatchObject({ platformKeyAvailable: true, requiresApiKey: true });
    expect(cat.providers.find((p) => p.id === 'ollama')).toMatchObject({ platformKeyAvailable: false, requiresApiKey: false, selfHosted: true, dataRegion: { code: 'DE' } });
    expect(JSON.stringify(cat)).not.toContain('sk-platform');
    expect(JSON.stringify(cat)).not.toContain('"co"');
  });
});

describe('TenantEmbeddingService re-embed', () => {
  it('rewrites every vector page by page and records progress', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 250 }));
    embeddingsCreate.mockImplementation(async ({ input }: { input: string[] }) => embedResponse(input.length, 1536));
    const svc = service();

    const state = await svc.reembedProject('p1');

    expect(embeddingsCreate.mock.calls.map(([arg]) => arg.input.length)).toEqual([100, 100, 50]);
    const updates = poolQuery.mock.calls.filter(([sql]) => String(sql).includes('UPDATE kb_embeddings_store'));
    expect(updates).toHaveLength(250);
    expect(updates[0][1][0]).toBe('id-00000');
    expect(updates[249][1][0]).toBe('id-00249');
    expect(state).toMatchObject({ status: 'COMPLETED', done: 250, total: 250, model: 'text-embedding-3-small' });

    const persisted = svc.prismaMock.project.update.mock.calls.map((c: any[]) => c[0].data.embeddingReembedState);
    expect(persisted[0]).toMatchObject({ status: 'RUNNING', done: 0, total: 250 });
    expect(persisted.filter((s: any) => s.status === 'RUNNING' && s.done > 0).map((s: any) => s.done)).toEqual([100, 200, 250]);
    expect(persisted[persisted.length - 1].status).toBe('COMPLETED');
  });

  it('records FAILED with the rows done when the provider breaks mid-way, without throwing', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 250 }));
    embeddingsCreate
      .mockImplementationOnce(async ({ input }: { input: string[] }) => embedResponse(input.length, 1536))
      .mockRejectedValueOnce(new (OpenAI as any).APIError(429, 'rate limited'));

    const state = await service().reembedProject('p1');

    expect(state.status).toBe('FAILED');
    expect(state.done).toBe(100);
    expect(state.total).toBe(250);
    expect(state.error).toContain('rate limited');
  });

  it('completes immediately on an empty store', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    const state = await service().reembedProject('p1');
    expect(state).toMatchObject({ status: 'COMPLETED', done: 0, total: 0 });
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('startReembed refuses while a recent run is active, and above the row limit', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 3 }));
    const running = { status: 'RUNNING', done: 1, total: 3, model: 'x', updatedAt: new Date().toISOString() };
    const busy = await service({ embeddingReembedState: running }).startReembed('p1').catch((e) => e);
    expect(responseCode(busy)).toBe('EMBEDDING_REEMBED_RUNNING');

    const stale = { ...running, updatedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() };
    const restarted = service({ embeddingReembedState: stale });
    expect(await restarted.startReembed('p1')).toEqual({ queued: true, total: 3 });
    expect(restarted.queueMock.add).toHaveBeenCalledTimes(1);

    const tooBig = await service({}, { config: { 'embedding.reembedMaxRows': '2' } }).startReembed('p1').catch((e) => e);
    expect(responseCode(tooBig)).toBe('EMBEDDING_REEMBED_TOO_LARGE');
  });
});

describe('TenantEmbeddingService search filter and input checks', () => {
  const searchCall = () => clientQuery.mock.calls.find(([sql]) => String(sql).includes('ORDER BY es.embedding'));

  beforeEach(() => {
    poolQuery.mockImplementation(storeWith({ vectors: 0, dims: 2 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 2));
  });

  it('binds the whole metadata filter as one jsonb containment parameter', async () => {
    const svc = service();
    await svc.search('p1', { query: 'q', namespace: 'docs', filter: { lang: 'en', tags: ['a'], meta: { v: 2 } } });
    const [sql, params] = searchCall()!;
    expect(sql).toContain('e.metadata @> $4::jsonb');
    expect(sql).not.toContain('jsonb_build_object');
    expect(params).toEqual(['[0,0]', 0.5, 'docs', JSON.stringify({ lang: 'en', tags: ['a'], meta: { v: 2 } }), 10]);
  });

  it('searches in one read-only transaction with the wider index scan', async () => {
    await service().search('p1', { query: 'q', limit: 60 });
    const statements = clientQuery.mock.calls.map(([sql]) => String(sql));
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements[1]).toContain("set_config('hnsw.iterative_scan', 'strict_order', true)");
    expect(clientQuery.mock.calls[1][1]).toEqual(['100']);
    expect(statements[statements.length - 1]).toBe('COMMIT');
  });

  it.each([
    ['a namespace over 128 characters', { content: 'a', namespace: 'n'.repeat(129) }],
    ['a namespace that is no string', { content: 'a', namespace: 5 }],
    ['metadata that is a list', { content: 'a', metadata: ['x'] }],
    ['metadata that is text', { content: 'a', metadata: 'x' }],
    ['a NUL character in the content', { content: 'a\0b' }],
    ['a NUL character in the metadata', { content: 'a', metadata: { k: 'a\0b' } }],
  ])('refuses to store %s before the text goes to the provider', async (_name, item) => {
    await expect(service().store('p1', item as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('refuses to search or delete in something that is no namespace', async () => {
    await expect(service().search('p1', { query: 'q', namespace: ['a'] as any })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service().deleteByNamespace('p1', undefined as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('adds no metadata condition for an absent or empty filter', async () => {
    const svc = service();
    await svc.search('p1', { query: 'q', filter: {} });
    const [sql, params] = searchCall()!;
    expect(sql).not.toContain('e.metadata @>');
    expect(params).toEqual(['[0,0]', 0.5, 10]);
  });

  it.each([
    ['an array', ['a']],
    ['a string', 'lang=en'],
    ['more than 10 keys', Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, i]))],
  ])('rejects a filter that is %s with 400', async (_label, filter) => {
    const err = await service().search('p1', { query: 'q', filter: filter as any }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it.each([[-0.1], [2.5], ['0.3'], [NaN], [Infinity]])('rejects threshold %p with 400', async (threshold) => {
    const err = await service().search('p1', { query: 'q', threshold: threshold as any }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toContain('threshold');
  });

  it('accepts threshold 0 and 2 and binds it', async () => {
    await service().search('p1', { query: 'q', threshold: 2 });
    expect(searchCall()![1][1]).toBe(2);
  });

  it.each([
    ['missing', undefined],
    ['empty', []],
    ['not UUIDs', ['abc']],
    ['too many', Array.from({ length: 1001 }, () => '00000000-0000-4000-8000-000000000000')],
  ])('deleteByIds rejects ids that are %s with 400 before touching the store', async (_label, ids) => {
    const svc = service();
    const err = await svc.deleteByIds('p1', ids as any).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it('deleteByIds deletes valid UUIDs', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 1 });
    const id = '3f1c2b9e-8a7d-4c1e-9f00-1234567890ab';
    expect(await service().deleteByIds('p1', [id])).toBe(1);
    expect(poolQuery.mock.calls[poolQuery.mock.calls.length - 1][1]).toEqual([[id]]);
  });
});

describe('TenantEmbeddingService AI switch and document projects', () => {
  afterEach(() => {
    delete process.env.AI_ENABLED;
  });

  it('answers 403 AI_DISABLED instead of a 500 when AI is switched off', async () => {
    process.env.AI_ENABLED = 'false';
    const svc = service();
    for (const call of [
      () => svc.search('p1', { query: 'q' }),
      () => svc.storeBatch('p1', [{ content: 'a' }]),
    ]) {
      const err = await call().catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(403);
      expect(responseCode(err)).toBe('AI_DISABLED');
    }
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('points a document project without pgvector at the Data Engine vectors, without blocking anyone', async () => {
    const nosql = await service({ pgvectorEnabled: false, databaseType: 'NOSQL' } as any)
      .search('p1', { query: 'q' })
      .catch((e) => e);
    expect(nosql).toBeInstanceOf(BadRequestException);
    expect(nosql.message).toContain('pgvector is not enabled');
    expect(nosql.message).toContain('Data Engine vector routes');

    const relational = await service({ pgvectorEnabled: false, databaseType: 'RELATIONAL' } as any)
      .search('p1', { query: 'q' })
      .catch((e) => e);
    expect(relational.message).not.toContain('Data Engine');

    // A document project with pgvector enabled works as before.
    poolQuery.mockImplementation(storeWith({ vectors: 0, dims: 2 }));
    embeddingsCreate.mockResolvedValue(embedResponse(1, 2));
    await expect(service({ databaseType: 'NOSQL' } as any).search('p1', { query: 'q' })).resolves.toEqual([]);
  });
});

describe('TenantEmbeddingService platform-key plan gate (shared with Data Engine vectors)', () => {
  const code = (err: any) => (err instanceof HttpException ? (err.getResponse() as any).code : undefined);

  it('a Free team on the platform key gets 403 EMBEDDING_PLAN_REQUIRED on store, batch and search, without a provider call', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(1));
    const svc = service({}, { planAllowed: false });
    for (const call of [
      () => svc.store('p1', { content: 'a' }),
      () => svc.storeBatch('p1', [{ content: 'a' }, { content: 'b' }]),
      () => svc.search('p1', { query: 'a' }),
    ]) {
      const err = await call().catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(403);
      expect(code(err)).toBe('EMBEDDING_PLAN_REQUIRED');
    }
    expect(embeddingsCreate).not.toHaveBeenCalled();
    expect(svc.budgetMock.assertWithinBudget).not.toHaveBeenCalled();
  });

  it('a Free team with its own key is not gated and not limited', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(1));
    const svc = service({ embeddingApiKey: 'sk-own' }, { planAllowed: false });
    await expect(svc.search('p1', { query: 'a' })).resolves.toEqual([]);
    expect(svc.entitlementsMock.assertTeamCanUsePlatformEmbeddings).not.toHaveBeenCalled();
    expect(svc.budgetMock.assertWithinBudget).not.toHaveBeenCalled();
  });

  it('an allowed plan on the platform key is checked against the team and the daily budget', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(1));
    const svc = service();
    await svc.search('p1', { query: 'a' });
    expect(svc.entitlementsMock.assertTeamCanUsePlatformEmbeddings).toHaveBeenCalledWith('t1');
    expect(svc.budgetMock.assertWithinBudget).toHaveBeenCalledWith('p1', 'platform', expect.any(Number));
    expect(svc.budgetMock.record).toHaveBeenCalledWith('p1', 10, 'platform');
  });

  it('status tells the dashboard whether the platform key may be used, and the daily limit', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
    const free = await service({}, { planAllowed: false }).getStatus('p1');
    expect(free).toMatchObject({ platformKeyAllowed: false, dailyTokens: { limit: 1_000_000, used: 0 } });
    expect(free.dailyTokens!.resetsAt).toMatch(/T00:00:00.000Z$/);
    const own = await service({ embeddingApiKey: 'sk-own' }, { planAllowed: false }).getStatus('p1');
    expect(own).toMatchObject({ platformKeyAllowed: true, dailyTokens: null });
  });

  it('a Free team re-embed ends FAILED naming the plan, without provider calls', async () => {
    poolQuery.mockImplementation(storeWith({ vectors: 5 }));
    const svc = service({}, { planAllowed: false });
    const state = await svc.reembedProject('p1');
    expect(state.status).toBe('FAILED');
    expect(state.error).toMatch(/Pro plan and above/);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });
});

describe('TenantEmbeddingService project endpoints and the platform keys', () => {
  const platformKeys = {
    'openai.apiKey': 'sk-platform',
    'embedding.cohere.apiKey': 'co-platform',
    'embedding.openrouter.apiKey': 'or-platform',
    'embedding.google.apiKey': 'g-platform',
    'embedding.voyage.apiKey': 'v-platform',
    'embedding.mistral.apiKey': 'm-platform',
    'embedding.ollama.apiKey': 'ol-platform',
    'embedding.ollama.baseUrl': 'https://ollama.platform.example',
  };
  const PLATFORM_KEY_VALUES = ['sk-platform', 'co-platform', 'or-platform', 'g-platform', 'v-platform', 'm-platform', 'ol-platform'];
  const ENDPOINT = 'https://gw.customer.example/v1';

  /** Nothing that left the process (fetch or the OpenAI client) carried a platform key. */
  const expectNoPlatformKeySent = () => {
    const sent = JSON.stringify([fetchMock.mock.calls, (OpenAI as unknown as jest.Mock).mock.calls]);
    for (const key of PLATFORM_KEY_VALUES) expect(sent).not.toContain(key);
  };

  beforeEach(() => {
    (OpenAI as unknown as jest.Mock).mockClear();
    poolQuery.mockImplementation(storeWith({ vectors: 0 }));
  });

  it.each(['openai', 'openrouter', 'mistral', 'voyage', 'cohere', 'google'] as const)(
    'setProvider refuses a %s endpoint without a key before any request',
    async (provider) => {
      const svc = service({}, { config: platformKeys });
      const err = await svc.setProvider('p1', { provider, baseUrl: ENDPOINT }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toMatch(/custom endpoint needs its own API key/i);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(embeddingsCreate).not.toHaveBeenCalled();
      expect(OpenAI).not.toHaveBeenCalled();
      expect(svc.prismaMock.project.update).not.toHaveBeenCalled();
    },
  );

  it('setProvider does not reuse a stored key of another vendor for a project endpoint', async () => {
    const svc = service({ embeddingApiKey: 'sk-old' }, { config: platformKeys });
    const err = await svc.setProvider('p1', { provider: 'cohere', baseUrl: ENDPOINT }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toMatch(/custom endpoint needs its own API key/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('setProvider probes a project endpoint with the key sent in the same request', async () => {
    const svc = service({}, { config: platformKeys });
    const probe = jest.spyOn(svc.providersMock, 'probe').mockResolvedValue({ dimensions: 1536, model: 'm' });
    await svc.setProvider('p1', { provider: 'mistral', baseUrl: ENDPOINT, apiKey: 'm-own' });
    expect(probe.mock.calls[0][0].config).toMatchObject({ baseUrl: ENDPOINT, apiKey: 'm-own' });
    expect(probe.mock.calls[0][0].keySource).toBe('project');
  });

  it('setProvider keeps the stored key of the same vendor for a project endpoint', async () => {
    const svc = service({ embeddingProvider: 'cohere', embeddingApiKey: 'co-own' }, { config: platformKeys });
    const probe = jest.spyOn(svc.providersMock, 'probe').mockResolvedValue({ dimensions: 1536, model: 'm' });
    await svc.setProvider('p1', { provider: 'cohere', baseUrl: ENDPOINT });
    expect(probe.mock.calls[0][0].config).toMatchObject({ baseUrl: ENDPOINT, apiKey: 'co-own' });
  });

  it('setProvider lets Ollama use a project endpoint without a key, and sends no key there', async () => {
    fetchMock.mockResolvedValue(ollamaResponse(1, 768));
    const svc = service({}, { config: platformKeys });
    await svc.setProvider('p1', { provider: 'ollama', baseUrl: 'https://ollama.customer.example' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://ollama.customer.example/api/embed');
    const headers = (fetchMock.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expectNoPlatformKeySent();
  });

  it.each(['cohere', 'mistral', 'google', 'voyage'] as const)(
    'a stored %s endpoint without a key fails with the missing-key error and sends nothing',
    async (provider) => {
      poolQuery.mockResolvedValue({ rows: [] });
      const svc = service({ embeddingProvider: provider, embeddingBaseUrl: ENDPOINT }, { config: platformKeys });
      for (const call of [
        () => svc.storeBatch('p1', [{ content: 'a' }]),
        () => svc.search('p1', { query: 'a' }),
      ]) {
        const err = await call().catch((e) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(err.message).toMatch(/API key configured/);
      }
      expect(fetchMock).not.toHaveBeenCalled();
      expectNoPlatformKeySent();
    },
  );

  it('a stored OpenAI endpoint without a key never builds a client with the platform key', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    embeddingsCreate.mockResolvedValue(embedResponse(1));
    const svc = service({ embeddingProvider: 'openai', embeddingBaseUrl: ENDPOINT }, { config: platformKeys });
    const err = await svc.search('p1', { query: 'a' }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(embeddingsCreate).not.toHaveBeenCalled();
    expectNoPlatformKeySent();
  });

  it('status and disclosure of a stored endpoint without a key report no key and send nothing', async () => {
    const svc = service({ embeddingProvider: 'cohere', embeddingBaseUrl: ENDPOINT }, { config: platformKeys });
    const status = await svc.getStatus('p1');
    expect(status).toMatchObject({ keySource: 'none', hasApiKey: false, dimensions: null });
    const d = await svc.getDisclosure('p1');
    expect(d.status).toBe('no_api_key');
    expect(d.provider.keySource).toBe('none');
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoPlatformKeySent();
  });

  it('a stored Ollama endpoint embeds without the platform Ollama key', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    fetchMock.mockResolvedValue(ollamaResponse(1, 1536));
    const svc = service(
      { embeddingProvider: 'ollama', embeddingBaseUrl: 'https://ollama.customer.example' },
      { config: platformKeys },
    );
    await svc.search('p1', { query: 'a' });
    expect(fetchMock).toHaveBeenCalled();
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/ollama\.customer\.example\//);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    }
    expectNoPlatformKeySent();
  });
});

describe('TenantEmbeddingService.disablePgvector', () => {
  beforeEach(() => {
    poolQuery.mockReset();
    poolQuery.mockResolvedValue({ rows: [] });
  });

  it('keeps the tables and the extension by default and says so', async () => {
    const svc = service();
    const result = await svc.disablePgvector('p1');
    expect(poolQuery).not.toHaveBeenCalled();
    expect(svc.prismaMock.project.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { pgvectorEnabled: false },
    });
    expect(result).toMatchObject({
      dataPreserved: true,
      tables: ['kb_embeddings', 'kb_embeddings_store'],
      extensionKept: true,
    });
    expect(result.note).toMatch(/kept/i);
  });

  it('an explicit dropData false still keeps everything', async () => {
    const svc = service();
    const result = await svc.disablePgvector('p1', { dropData: false });
    expect(poolQuery).not.toHaveBeenCalled();
    expect(result.dataPreserved).toBe(true);
  });

  it('dropData true removes only the two embedding tables, never the extension', async () => {
    const svc = service();
    const result = await svc.disablePgvector('p1', { dropData: true });
    expect(poolQuery).toHaveBeenCalledTimes(1);
    const sql = String(poolQuery.mock.calls[0][0]);
    expect(sql).toContain('"kb_embeddings_store", "kb_embeddings"');
    expect(sql).not.toMatch(/EXTENSION/i);
    expect(svc.prismaMock.project.update).toHaveBeenCalled();
    expect(result).toMatchObject({ dataPreserved: false, tables: [], extensionKept: true });
  });

  it('a failed removal leaves pgvector enabled', async () => {
    poolQuery.mockRejectedValue(new Error('must be owner'));
    const svc = service();
    await expect(svc.disablePgvector('p1', { dropData: true })).rejects.toThrow(/pgvector was not disabled/);
    expect(svc.prismaMock.project.update).not.toHaveBeenCalled();
  });
});
