import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { SearchService } from './search.service';
import { VectorStoreService } from '../embedding/vector-store.service';
import { RecommendationService } from '../recommendation/recommendation.service';
import { RagService as AiRagService } from '../ai/rag.service';

/**
 * Search, recommendations and AI retrieval only ever read records of a team
 * the caller belongs to.
 */

const MEMBERS: Record<string, string[]> = { t1: ['u1'], t2: ['u2'] };
const PROJECTS: Record<string, { id: string; teamId: string; status: string }> = {
  p1: { id: 'p1', teamId: 't1', status: 'ACTIVE' },
  p2: { id: 'p2', teamId: 't2', status: 'ACTIVE' },
};

function buildPrisma(activeTeamId: string | null = 't1') {
  return {
    project: {
      findFirst: jest.fn(async ({ where }: any) => PROJECTS[where.id] ?? null),
    },
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) => {
        const { teamId, userId } = where.teamId_userId;
        return MEMBERS[teamId]?.includes(userId) ? { userId } : null;
      }),
    },
    user: {
      findUnique: jest.fn(async () => ({ activeTeamId })),
    },
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
  };
}

function buildSearch(activeTeamId: string | null = 't1') {
  const prisma: any = buildPrisma(activeTeamId);
  const embedding: any = { generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) };
  const vectorStore: any = { findSimilar: jest.fn().mockResolvedValue([]) };
  const service = new SearchService(prisma, embedding, vectorStore);
  return { service, prisma, embedding, vectorStore };
}

describe('SearchService scope', () => {
  it('rejects a team the caller is not a member of', async () => {
    const { service, vectorStore, prisma } = buildSearch();
    await expect(
      service.search({ userId: 'u1', query: 'users', teamId: 't2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('rejects a project of a team the caller is not a member of', async () => {
    const { service, vectorStore, prisma } = buildSearch();
    await expect(
      service.search({ userId: 'u1', query: 'users', projectId: 'p2' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('rejects an unknown project', async () => {
    const { service } = buildSearch();
    await expect(
      service.search({ userId: 'u1', query: 'users', projectId: 'nope' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns nothing when projectId and teamId disagree', async () => {
    const { service, vectorStore, prisma } = buildSearch();
    await expect(
      service.search({ userId: 'u1', query: 'users', projectId: 'p1', teamId: 't2' }),
    ).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('returns nothing when no team can be resolved', async () => {
    const { service, vectorStore, prisma } = buildSearch(null);
    await expect(service.search({ userId: 'u1', query: 'users' })).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('returns nothing when the active team is no longer the caller\'s', async () => {
    const { service, vectorStore, prisma } = buildSearch('t2');
    await expect(service.search({ userId: 'u1', query: 'users' })).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('scopes both searches to the project and its team for a member', async () => {
    const { service, vectorStore, prisma } = buildSearch();
    await service.search({ userId: 'u1', query: 'users', projectId: 'p1' });
    expect(vectorStore.findSimilar).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ projectId: 'p1', teamId: 't1' }),
    );
    const params = prisma.$queryRawUnsafe.mock.calls[0].slice(1);
    expect(params).toEqual(expect.arrayContaining(['p1', 't1']));
  });

  it('scopes to the active team when no ids are given', async () => {
    const { service, vectorStore, prisma } = buildSearch('t1');
    await service.search({ userId: 'u1', query: 'users' });
    expect(vectorStore.findSimilar).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ teamId: 't1' }),
    );
    const [sql, ...params] = prisma.$queryRawUnsafe.mock.calls[0];
    // A text match counts on its own; the id is a UUID and is never like the words someone types.
    expect(sql).not.toMatch(/WHERE\s+similarity\(er\.entity_id/);
    expect(sql).toContain('er.team_id =');
    expect(params).toContain('t1');
  });

  it('keyword search refuses to run without a scope', async () => {
    const { service, prisma } = buildSearch();
    const result = await (service as any).keywordSearch('users', { limit: 10 });
    expect(result).toEqual([]);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('VectorStoreService.findSimilar scope', () => {
  it('returns nothing and runs no query without projectId or teamId', async () => {
    const prisma: any = { $queryRawUnsafe: jest.fn().mockResolvedValue([]) };
    const store = new VectorStoreService(prisma);
    await expect(store.findSimilar([0.1, 0.2], {})).resolves.toEqual([]);
    await expect(store.findSimilar([0.1, 0.2])).resolves.toEqual([]);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('filters by the given scope', async () => {
    const row = { entity_type: 'project', entity_id: 'p1', project_id: 'p1', team_id: 't1', metadata: null, distance: 0.25 };
    const prisma: any = {
      $queryRawUnsafe: jest.fn().mockResolvedValueOnce([]).mockResolvedValue([row]),
      $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    };
    const store = new VectorStoreService(prisma);
    await expect(store.findSimilar([0.1], { teamId: 't1' })).resolves.toEqual([
      expect.objectContaining({ entityId: 'p1', teamId: 't1', score: 0.75 }),
    ]);
    // The scan settings first, then the search, both in one transaction.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRawUnsafe.mock.calls[0][0]).toContain('hnsw.ef_search');
    const [sql, ...params] = prisma.$queryRawUnsafe.mock.calls[1];
    expect(sql).toContain('er.team_id =');
    expect(params).toContain('t1');
  });
});

describe('RecommendationService scope', () => {
  function buildRec() {
    const prisma: any = {
      ...buildPrisma(),
      sqlAuditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const embedding: any = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      enqueueJob: jest.fn(),
    };
    const vectorStore: any = { findSimilar: jest.fn().mockResolvedValue([]) };
    const redis: any = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    const service = new RecommendationService(prisma, embedding, vectorStore, redis);
    return { service, prisma, embedding, vectorStore };
  }

  it('similar queries: nothing for a project of another team', async () => {
    const { service, vectorStore } = buildRec();
    await expect(service.getSimilarQueries('u1', 'p2', 'select 1')).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
  });

  it('similar queries: nothing without a projectId', async () => {
    const { service, vectorStore } = buildRec();
    await expect(
      service.getSimilarQueries('u1', undefined as any, 'select 1'),
    ).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
  });

  it('similar queries: runs for a member', async () => {
    const { service, vectorStore } = buildRec();
    await service.getSimilarQueries('u1', 'p1', 'select 1');
    expect(vectorStore.findSimilar).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ projectId: 'p1' }),
    );
  });

  it('related patterns: nothing for another team', async () => {
    const { service, vectorStore } = buildRec();
    await expect(service.getRelatedPatterns('u1', 't2', 'select 1')).resolves.toEqual([]);
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
  });

  it('related patterns: runs for a member', async () => {
    const { service, vectorStore } = buildRec();
    await service.getRelatedPatterns('u1', 't1', 'select 1');
    expect(vectorStore.findSimilar).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ teamId: 't1' }),
    );
  });

  it('session index: skipped for a project of another team', async () => {
    const { service, prisma, embedding } = buildRec();
    await service.indexUserSession('u1', 'p2');
    expect(prisma.sqlAuditLog.findMany).not.toHaveBeenCalled();
    expect(embedding.enqueueJob).not.toHaveBeenCalled();
  });
});

describe('AI RagService.retrieveContext scope', () => {
  it('retrieves nothing without a project', async () => {
    const embedding: any = { generateEmbedding: jest.fn().mockResolvedValue([0.1]) };
    const vectorStore: any = { findSimilar: jest.fn().mockResolvedValue([]) };
    const rag = new AiRagService(embedding, vectorStore);
    await expect(rag.retrieveContext('how many users', {})).resolves.toBe('');
    expect(vectorStore.findSimilar).not.toHaveBeenCalled();
  });

  it('scopes retrieval to the given project', async () => {
    const embedding: any = { generateEmbedding: jest.fn().mockResolvedValue([0.1]) };
    const vectorStore: any = { findSimilar: jest.fn().mockResolvedValue([]) };
    const rag = new AiRagService(embedding, vectorStore);
    await rag.retrieveContext('how many users', { projectId: 'p1' });
    expect(vectorStore.findSimilar).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ projectId: 'p1' }),
    );
  });
});
