jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../sql/sql.service', () => ({ SqlService: class {} }));
jest.mock('../projects/project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: { FLOW_RUN_FINISHED: 'flow.run_finished' },
}));
jest.mock('./flow-url-guard', () => ({
  ...jest.requireActual('./flow-url-guard'),
  assertSafeUrl: jest.fn(async () => undefined),
  resolveSafeUrl: jest.fn(async () => ({ address: '93.184.216.34', family: 4 })),
}));
jest.mock('axios', () => ({ __esModule: true, default: { request: jest.fn() } }));

import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { FlowTemplateContext, renderBody, renderHeaders, renderTemplate } from './flow-template';
import { FlowsService, assertNoTemplateInOrigin } from './flows.service';

const ctx: FlowTemplateContext = {
  input: { name: 'Ada', order: { id: 7, items: [1, 2] }, q: 'a b/c?d=1' },
  steps: [{ type: 'http.request', ok: true, status: 201, detail: 'done' }],
  run: { id: 'r1' },
  flow: { id: 'f1', name: 'Notify' },
};

describe('flow templates (#165)', () => {
  it('replaces input, steps, run and flow values', () => {
    expect(renderTemplate('Hello {{input.name}} ({{ steps.0.status }}) {{run.id}} {{flow.name}}', ctx)).toBe(
      'Hello Ada (201) r1 Notify',
    );
  });

  it('a missing value is empty, an object is JSON, other {{…}} text stays as written', () => {
    expect(renderTemplate('[{{input.nope}}][{{steps.5.status}}]', ctx)).toBe('[][]');
    expect(renderTemplate('{{input.order}}', ctx)).toBe('{"id":7,"items":[1,2]}');
    expect(renderTemplate('{{trigger.payload}} {{ x }}', ctx)).toBe('{{trigger.payload}} {{ x }}');
  });

  it('never reads prototype properties', () => {
    expect(renderTemplate('{{input.constructor}}{{input.__proto__}}', ctx)).toBe('');
  });

  it('URL-encodes values in a URL', () => {
    expect(renderTemplate('https://x.test/s/{{input.q}}', ctx, { encode: true })).toBe(
      'https://x.test/s/a%20b%2Fc%3Fd%3D1',
    );
  });

  it('refuses a value that would move the URL path up, allows it in the query', () => {
    const dots = (v: string) => ({ ...ctx, input: { v } });
    for (const v of ['.', '..']) {
      expect(() => renderTemplate('https://x.test/users/{{input.v}}/notes', dots(v), { encode: true })).toThrow(/URL path/);
    }
    expect(renderTemplate('https://x.test/s?q={{input.v}}', dots('..'), { encode: true })).toBe('https://x.test/s?q=..');
    expect(renderTemplate('https://x.test/{{input.v}}', dots('v1..2'), { encode: true })).toBe('https://x.test/v1..2');
  });

  it('half an emoji in a URL value does not throw', () => {
    expect(renderTemplate('https://x.test/{{input.v}}', { ...ctx, input: { v: 'a\ud83d' } }, { encode: true })).toBe(
      'https://x.test/a%EF%BF%BD',
    );
  });

  it('renders a body deeply; a lone placeholder keeps the value type', () => {
    expect(renderBody({ who: 'Hi {{input.name}}', order: '{{input.order}}', n: 3, list: ['{{steps.0.ok}}'] }, ctx)).toEqual({
      who: 'Hi Ada',
      order: { id: 7, items: [1, 2] },
      n: 3,
      list: [true],
    });
  });

  it('drops a header whose rendered value has a line break', () => {
    const bad = { ...ctx, input: { v: 'x\r\nX-Evil: 1' } };
    expect(renderHeaders({ 'X-A': '{{input.v}}', 'X-B': 'ok' }, bad)).toEqual({ 'X-B': 'ok' });
  });

  it('refuses placeholders in a URL host', () => {
    expect(() => assertNoTemplateInOrigin('https://{{input.host}}/x')).toThrow(BadRequestException);
    expect(() => assertNoTemplateInOrigin('https://api.{{input.h}}.com/x')).toThrow(BadRequestException);
    expect(() => assertNoTemplateInOrigin('https://example.com/orders/{{input.id}}?q={{input.q}}')).not.toThrow();
  });
});

describe('FlowsService.execute with templates and the project log (#165)', () => {
  it('passes input and earlier step results to later actions and logs the run end', async () => {
    (axios.request as jest.Mock).mockResolvedValue({ status: 200 });
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) },
      flowRun: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          projectId: 'p1',
          startedAt: null,
          input: { name: 'Ada', id: 'o 1' },
          flow: {
            id: 'f1',
            name: 'Notify',
            actions: [
              { type: 'log', message: 'hello {{input.name}}' },
              { type: 'http.request', method: 'POST', url: 'https://example.com/o/{{input.id}}', body: { msg: '{{steps.0.detail}}' } },
            ],
          },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const svc = new FlowsService(prisma as any, {} as any, {} as any, {} as any, undefined, undefined, activity as any);
    await svc.execute('r1');
    const last = prisma.flowRun.update.mock.calls.at(-1)[0].data;
    expect(last.status).toBe('success');
    expect(last.result[0]).toMatchObject({ type: 'log', ok: true, detail: 'hello Ada' });
    expect((axios.request as jest.Mock).mock.calls[0][0]).toMatchObject({
      url: 'https://example.com/o/o%201',
      data: { msg: 'hello Ada' },
    });
    expect(activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ kind: 'flow.run_finished' }));
    expect(activity.append.mock.calls[0][1].title).toContain('succeeded');
  });
});
