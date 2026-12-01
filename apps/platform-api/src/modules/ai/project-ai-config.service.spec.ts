import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectAiConfigService } from './project-ai-config.service';
import * as provider from './ai-provider';

jest.mock('../teams/role-permissions', () => ({ roleAllows: jest.fn().mockResolvedValue(true) }));
const { roleAllows } = jest.requireMock('../teams/role-permissions');

function makePrisma(row: any = null) {
  const store: { row: any } = { row };
  return {
    store,
    project: {
      findFirst: jest.fn().mockImplementation(async () => ({ teamId: 't1', aiConfig: store.row })),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'ADMIN' }) },
    projectAiConfig: {
      findUnique: jest.fn().mockImplementation(async () => store.row),
      upsert: jest.fn().mockImplementation(async ({ create }: any) => (store.row = { ...create })),
      deleteMany: jest.fn().mockImplementation(async () => (store.row = null)),
    },
  };
}

describe('ProjectAiConfigService', () => {
  beforeEach(() => {
    process.env.DB_CRED_ENC_KEY = 'a'.repeat(64);
    jest.spyOn(provider, 'verifyKey').mockResolvedValue();
    (roleAllows as jest.Mock).mockResolvedValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  it('saves an encrypted key, shows only the last four characters and never the key', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    const view = await s.set('p1', 'u1', { provider: 'claude', apiKey: 'sk-ant-secret-1234', model: 'claude-haiku-5-5' });
    expect(view).toMatchObject({ configured: true, provider: 'claude', model: 'claude-haiku-5-5', keyHint: '…1234' });
    expect(JSON.stringify(view)).not.toContain('secret');
    expect(prisma.store.row.apiKeyEnc).toMatch(/^enc:/);
    expect(prisma.store.row.apiKeyEnc).not.toContain('secret');
    const runtime = await s.runtimeFor('p1', 'u1');
    expect(runtime).toEqual({ provider: 'claude', apiKey: 'sk-ant-secret-1234', model: 'claude-haiku-5-5' });
  });

  it('rejects an unknown provider, a missing key and a key the provider refuses, saving nothing', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    await expect(s.set('p1', 'u1', { provider: 'mistral', apiKey: 'x'.repeat(20) })).rejects.toBeInstanceOf(BadRequestException);
    await expect(s.set('p1', 'u1', { provider: 'gemini' })).rejects.toThrow('apiKey is required');
    (provider.verifyKey as jest.Mock).mockRejectedValueOnce(new provider.AiProviderError('API key not valid', 400));
    await expect(s.set('p1', 'u1', { provider: 'gemini', apiKey: 'AIza-bad-key-1' })).rejects.toThrow('The key was not saved.');
    expect(prisma.projectAiConfig.upsert).not.toHaveBeenCalled();
  });

  it('keeps the saved key when only the model changes', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    await s.set('p1', 'u1', { provider: 'openai', apiKey: 'sk-openai-abcdef' });
    const view = await s.set('p1', 'u1', { provider: 'openai', model: 'gpt-4o' });
    expect(view.model).toBe('gpt-4o');
    expect(await s.runtimeFor('p1', 'u1')).toMatchObject({ apiKey: 'sk-openai-abcdef' });
  });

  it('lets members read but only a role with the credentials permission change or remove', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    (roleAllows as jest.Mock).mockResolvedValue(false);
    await expect(s.get('p1', 'u1')).resolves.toMatchObject({ configured: false });
    await expect(s.set('p1', 'u1', { provider: 'openai', apiKey: 'sk-openai-abcdef' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(s.remove('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('says so, never falls back, when the saved key cannot be decrypted', async () => {
    const prisma = makePrisma({ provider: 'claude', apiKeyEnc: 'enc:not-valid-ciphertext', keyLast4: 'abcd', model: null });
    const s = new ProjectAiConfigService(prisma as never);
    expect(await s.runtimeFor('p1', 'u1')).toEqual({ unreadable: true, provider: 'claude' });
    process.env.DB_CRED_ENC_KEY = 'b'.repeat(64);
    expect(await s.runtimeFor('p1', 'u1')).toEqual({ unreadable: true, provider: 'claude' });
  });

  it('tests a candidate key or the saved key without saving anything or returning the key', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    await expect(s.test('p1', 'u1', { provider: 'claude', apiKey: 'sk-ant-candidate-1' })).resolves.toEqual({ ok: true, provider: 'claude', model: provider.DEFAULT_MODELS.claude });
    expect(provider.verifyKey).toHaveBeenCalledWith('claude', 'sk-ant-candidate-1', null);
    expect(prisma.projectAiConfig.upsert).not.toHaveBeenCalled();
    await s.set('p1', 'u1', { provider: 'openai', apiKey: 'sk-openai-abcdef' });
    (provider.verifyKey as jest.Mock).mockClear();
    const res = await s.test('p1', 'u1', {});
    expect(res.provider).toBe('openai');
    expect(JSON.stringify(res)).not.toContain('abcdef');
    expect(provider.verifyKey).toHaveBeenCalledWith('openai', 'sk-openai-abcdef', null);
  });

  it('reports the provider reason when a test fails and needs the credentials permission', async () => {
    const prisma = makePrisma();
    const s = new ProjectAiConfigService(prisma as never);
    (provider.verifyKey as jest.Mock).mockRejectedValueOnce(new provider.AiProviderError('Anthropic Claude rejected the API key (401)', 401, 'invalid_key'));
    await expect(s.test('p1', 'u1', { provider: 'claude', apiKey: 'sk-ant-bad-12345' })).rejects.toThrow('rejected the API key');
    (roleAllows as jest.Mock).mockResolvedValue(false);
    await expect(s.test('p1', 'u1', { provider: 'claude', apiKey: 'sk-ant-bad-12345' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns no runtime key for somebody who is not on the project team', async () => {
    const prisma = makePrisma({ provider: 'openai', apiKeyEnc: 'x', keyLast4: 'abcd', model: null });
    prisma.project.findFirst.mockResolvedValueOnce(null);
    expect(await new ProjectAiConfigService(prisma as never).runtimeFor('p1', 'stranger')).toBeNull();
  });
});
