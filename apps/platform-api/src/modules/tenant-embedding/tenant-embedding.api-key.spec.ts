jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('pg', () => ({ Pool: jest.fn() }));

import { BadRequestException } from '@nestjs/common';
import { TenantEmbeddingService } from './tenant-embedding.service';
import { EmbeddingProviderError } from '../embedding/providers/embedding-provider';
import { ProjectEmbeddingService } from '../embedding/project-embedding.service';
import { EmbeddingProviderService } from '../embedding/providers/embedding-provider.service';
import { OpenAiEmbeddingProvider } from '../embedding/providers/openai.provider';

/** #24: a project API key is tried with one tiny request before it is stored. */
function build(probe: jest.Mock) {
  const prisma = { project: { update: jest.fn(async () => ({})) } };
  const providers = { forProject: jest.fn((p: any) => ({ config: { provider: 'openai' }, project: p })), probe };
  const projectEmbedding = new ProjectEmbeddingService(providers as any, {} as any, prisma as any, {} as any);
  const svc = new TenantEmbeddingService(prisma as any, { get: () => undefined } as any, providers as any, {} as any, projectEmbedding);
  (svc as any).getProject = jest.fn(async () => ({ id: 'p1', embeddingProvider: 'openai' }));
  return { svc, prisma, providers };
}

describe('TenantEmbeddingService.setEmbeddingApiKey', () => {
  it('refuses a key the provider rejects, and stores nothing', async () => {
    const probe = jest.fn().mockRejectedValue(new EmbeddingProviderError('openai', 401, 'auth' as any, 'Incorrect API key provided'));
    const { svc, prisma } = build(probe);
    await expect(svc.setEmbeddingApiKey('p1', 'fake')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setEmbeddingApiKey('p1', 'fake')).rejects.toThrow(/did not accept this key.*not saved/);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('stores a key that works, trimmed, probing with that key', async () => {
    const probe = jest.fn().mockResolvedValue({ dimensions: 1536, model: 'm' });
    const { svc, prisma, providers } = build(probe);
    await svc.setEmbeddingApiKey('p1', '  sk-good  ');
    expect(providers.forProject).toHaveBeenCalledWith(expect.objectContaining({ embeddingApiKey: 'sk-good' }));
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { embeddingApiKey: 'sk-good' } });
  });

  it('clears with null without a probe, and refuses an empty string', async () => {
    const probe = jest.fn();
    const { svc, prisma } = build(probe);
    await svc.setEmbeddingApiKey('p1', null);
    expect(probe).not.toHaveBeenCalled();
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { embeddingApiKey: null } });
    await expect(svc.setEmbeddingApiKey('p1', '   ')).rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * #24 reopened (regression scan, 2026-12-04): "sk-fake-qa" was saved because the
 * status page had already probed the platform key for the same endpoint and
 * model, and that cached probe answered for the project key too. This runs the
 * real provider service (only the HTTP call is faked, answering by key) so the
 * whole save path is covered, cache included.
 */
describe('TenantEmbeddingService.setEmbeddingApiKey with the real provider service', () => {
  let embedSpy: jest.SpyInstance;

  beforeEach(() => {
    embedSpy = jest
      .spyOn(OpenAiEmbeddingProvider.prototype, 'embed')
      .mockImplementation(async function (this: any) {
        if (this.client.apiKey === 'sk-platform' || this.client.apiKey === 'sk-real-project') {
          return { vectors: [[0.1, 0.2, 0.3]], tokenCount: 3, model: 'text-embedding-3-small', dimensions: 3 };
        }
        throw new EmbeddingProviderError('openai', 401, 'auth' as any, 'Incorrect API key provided');
      });
  });

  afterEach(() => embedSpy.mockRestore());

  function buildReal() {
    const prisma = { project: { update: jest.fn(async () => ({})) } };
    const providers = new EmbeddingProviderService({ get: (k: string) => (k === 'openai.apiKey' ? 'sk-platform' : undefined) } as any);
    const projectEmbedding = new ProjectEmbeddingService(providers, {} as any, prisma as any, {} as any);
    const svc = new TenantEmbeddingService(prisma as any, { get: () => undefined } as any, providers, {} as any, projectEmbedding);
    const project = { id: 'p1', embeddingProvider: null, embeddingModel: null, embeddingBaseUrl: null, embeddingApiKey: null };
    (svc as any).getProject = jest.fn(async () => project);
    return { svc, prisma, providers, project };
  }

  it('refuses a fake key even after the platform key was probed and cached', async () => {
    const { svc, prisma, providers, project } = buildReal();
    // What the embeddings page does on load: probe the platform configuration.
    await providers.probe(providers.forProject(project));
    expect(embedSpy).toHaveBeenCalledTimes(1);

    await expect(svc.setEmbeddingApiKey('p1', 'sk-fake-qa')).rejects.toThrow(/did not accept this key.*not saved/);
    expect(embedSpy).toHaveBeenCalledTimes(2);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('saves a key the provider accepts', async () => {
    const { svc, prisma } = buildReal();
    await svc.setEmbeddingApiKey('p1', 'sk-real-project');
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { embeddingApiKey: 'sk-real-project' } });
  });
});
