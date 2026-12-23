const create = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ chat: { completions: { create } } })),
}));

import { AgentRunnerService } from './agent-runner.service';

const reply = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
const callTool = (name: string, args = '{}') => ({
  choices: [{
    finish_reason: 'tool_calls',
    message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: args } }] },
  }],
});

function world(o: { toolIds?: string[]; history?: any[]; member?: boolean; maxSteps?: number } = {}) {
  const run: any = { id: 'r1', status: 'running' };
  const events: Array<{ event: string; data: any }> = [];
  const res: any = {
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    end: jest.fn(),
    write: jest.fn((chunk: string) => {
      const m = /^event: (\S+)\ndata: (.*)\n/.exec(chunk);
      if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
    }),
  };
  const prisma: any = {
    project: { findFirst: jest.fn(async () => ({ id: 'p1', teamId: 't1' })) },
    teamMember: { findUnique: jest.fn(async () => (o.member === false ? null : { id: 'm1' })) },
  };
  const creationRepo: any = {
    getAgent: jest.fn(async () => ({ id: 'a1', name: 'A', status: 'active', currentVersionId: 'v1' })),
    getVersion: jest.fn(async () => ({
      id: 'v1', model: 'm', systemPrompt: 'be brief', maxSteps: o.maxSteps ?? 3, toolsConfig: { toolIds: o.toolIds ?? ['rag_search'] },
    })),
    createRun: jest.fn(async () => run),
    finishRun: jest.fn(async (_id: string, patch: any) => {
      if (run.status !== 'running') return false;
      Object.assign(run, patch);
      return true;
    }),
    getRun: jest.fn(async () => run),
    listEnabledTools: jest.fn(async () => [{ toolId: 'rag_search' }, { toolId: 'http_caller' }]),
  };
  const agentRepo: any = {
    getThread: jest.fn(async () => ({ id: 'th1' })),
    createThread: jest.fn(async () => ({ id: 'th1' })),
    addMessage: jest.fn(async () => ({ id: 'msg' })),
    listRecentMessages: jest.fn(async () => o.history ?? []),
    recordToolCall: jest.fn(async () => ({ id: 'tc1' })),
    recordPolicyEvent: jest.fn(async () => undefined),
    recordAttachment: jest.fn(async () => undefined),
  };
  const policy: any = { evaluate: jest.fn(async () => ({ allowed: true })) };
  const adapters: any[] = ['rag_search', 'http_caller'].map((toolId) => ({
    toolId, execute: jest.fn(async () => ({ output: { ok: toolId } })),
  }));
  const service = new AgentRunnerService(prisma, creationRepo, agentRepo, policy, { append: jest.fn() } as any, adapters);
  return { service, run, res, events, creationRepo, agentRepo, policy, adapters };
}

beforeEach(() => create.mockReset());
afterEach(() => delete process.env.AI_ENABLED);

it('answers 503 before anything is stored or streamed when AI is switched off', async () => {
  process.env.AI_ENABLED = 'false';
  const w = world();
  await expect(w.service.run('p1', 'u1', 'a1', { message: 'hi' }, w.res)).rejects.toMatchObject({ status: 503 });
  expect(w.creationRepo.createRun).not.toHaveBeenCalled();
  expect(w.agentRepo.createThread).not.toHaveBeenCalled();
  expect(w.res.flushHeaders).not.toHaveBeenCalled();
});

it('refuses a caller who is not on the team', async () => {
  const w = world({ member: false });
  await expect(w.service.run('p1', 'u2', 'a1', { message: 'hi' }, w.res)).rejects.toMatchObject({ status: 403 });
  expect(create).not.toHaveBeenCalled();
});

it('sends the message to the model when no thread is wanted', async () => {
  create.mockResolvedValue(reply('hello'));
  const w = world();
  await w.service.run('p1', undefined, 'a1', { message: 'hi', createThread: false }, w.res);
  expect(create.mock.calls[0][0].messages.slice(0, 2)).toEqual([
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'hi' },
  ]);
  expect(w.agentRepo.addMessage).not.toHaveBeenCalled();
  expect(w.run.status).toBe('completed');
});

it('sends the newest thread messages and stores both sides', async () => {
  create.mockResolvedValue(reply('hello'));
  const w = world({ history: [{ role: 'user', content: 'hi' }] });
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(w.agentRepo.listRecentMessages).toHaveBeenCalledWith('p1', 'th1', 50);
  expect(w.agentRepo.addMessage.mock.calls.map((c: any[]) => c[0].role)).toEqual(['user', 'assistant']);
  expect(w.events.at(-1)).toMatchObject({ event: 'final', data: { content: 'hello' } });
});

it.each(['addMessage', 'listRecentMessages'])('ends the stream and fails the run when %s fails', async (method) => {
  const w = world();
  w.agentRepo[method].mockRejectedValue(new Error('db down'));
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(w.run).toMatchObject({ status: 'failed', error: 'db down' });
  expect(w.events.at(-1)!.event).toBe('error');
  expect(w.res.end).toHaveBeenCalledTimes(1);
});

it('denies a tool that exists but is not on the version, and runs one that is', async () => {
  create.mockResolvedValueOnce(callTool('http_caller')).mockResolvedValueOnce(callTool('rag_search')).mockResolvedValue(reply('ok'));
  const w = world();
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(w.adapters[1].execute).not.toHaveBeenCalled();
  expect(w.adapters[0].execute).toHaveBeenCalledTimes(1);
  expect(w.agentRepo.recordPolicyEvent.mock.calls.map((c: any[]) => c[0].decision)).toEqual(['deny', 'allow']);
  expect(w.events.find((e) => e.event === 'tool_denied')!.data.reasonCode).toBe('TOOL_NOT_GRANTED');
});

it('stops at the next step after a cancel and keeps the cancelled status', async () => {
  const w = world();
  create.mockImplementation(async () => {
    w.run.status = 'cancelled';
    return callTool('rag_search');
  });
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(create).toHaveBeenCalledTimes(1);
  expect(w.run.status).toBe('cancelled');
  expect(w.events.at(-1)!.event).toBe('cancelled');
  expect(w.res.end).toHaveBeenCalledTimes(1);
});

it('never takes more steps than the version allows', async () => {
  create.mockResolvedValue(callTool('rag_search'));
  const w = world({ maxSteps: 2 });
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(create).toHaveBeenCalledTimes(2);
});

it('reports a cancel that lands in the same instant as the finish instead of overwriting it', async () => {
  create.mockResolvedValue(reply('done'));
  const w = world();
  w.creationRepo.finishRun.mockImplementation(async () => {
    w.run.status = 'cancelled';
    return false;
  });
  await w.service.run('p1', undefined, 'a1', { message: 'hi' }, w.res);
  expect(w.run.status).toBe('cancelled');
  expect(w.events.at(-1)!.event).toBe('cancelled');
  expect(w.events.some((e) => e.event === 'final')).toBe(false);
  expect(w.res.end).toHaveBeenCalledTimes(1);
});
