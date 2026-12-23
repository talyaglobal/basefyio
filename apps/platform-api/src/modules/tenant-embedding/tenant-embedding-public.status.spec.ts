import { TenantEmbeddingPublicController } from './tenant-embedding-public.controller';

/** QA #631: the anon key read the provider, model, key source, base URL and row count from /status. */
describe('GET /rest/v1/embeddings/status by key role', () => {
  const full = {
    pgvectorEnabled: true,
    pgvectorEnabledAt: new Date(),
    hasApiKey: true,
    embeddingCount: 42,
    provider: 'openai',
    providerName: 'OpenAI',
    model: 'text-embedding-3-small',
    configSource: 'project',
    keySource: 'project',
    baseUrl: 'https://internal.example/v1',
    dimensions: 1536,
    dataRegion: 'US',
    dailyTokens: { limit: 1, used: 0, resetsAt: 'x' },
  };
  const svc = { getStatus: jest.fn(async () => full) };
  const ctrl = new TenantEmbeddingPublicController(svc as any);
  const req = (role: 'anon' | 'service', dbRole: string) => ({ apiKeyPayload: { projectId: 'p', role, dbRole } }) as any;

  it('the anon key gets only enabled, pgvectorEnabled and dimensions', async () => {
    await expect(ctrl.status(req('anon', 'anon'))).resolves.toEqual({ enabled: true, pgvectorEnabled: true, dimensions: 1536 });
  });

  it('the anon key with an end-user token gets the same short answer', async () => {
    await expect(ctrl.status(req('anon', 'authenticated'))).resolves.toEqual({ enabled: true, pgvectorEnabled: true, dimensions: 1536 });
  });

  it('the service key gets the full status', async () => {
    const res: any = await ctrl.status(req('service', 'service_role'));
    expect(res).toMatchObject({ provider: 'openai', keySource: 'project', baseUrl: 'https://internal.example/v1', embeddingCount: 42 });
  });
});
