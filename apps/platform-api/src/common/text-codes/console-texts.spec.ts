import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { computeModel, recommendations } from '../../modules/capacity/capacity-model';
import { CapacityController } from '../../modules/capacity/capacity.controller';
import { PlatformStatusController } from '../../modules/platform-status/platform-status.controller';
import { COMPONENT_IDS, COMPONENT_LABELS } from '../../modules/platform-status/platform-status.service';
import { CAMPAIGN_ERRORS, CONSOLE_TEXTS, consoleTextCodes, withCampaignErrorCodes } from './console-texts';

const SRC = join(__dirname, '../..');
const MESSAGES = join(SRC, '../../admin-ui/messages');
const codeOf = (line: string) => consoleTextCodes([line]).textCodes?.[line];

/** Every English text an expression can be, with a value of the run time as `{}`. */
function texts(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return texts(node.expression);
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce(
      (heads, span) => heads.flatMap((head) => (ts.isConditionalExpression(span.expression) ? texts(span.expression) : ['{}']).map((v) => head + v + span.literal.text)),
      [node.head.text],
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return texts(node.left).flatMap((a) => texts(node.right).map((b) => a + b));
  }
  return ['{}'];
}

/** The line as it could read, with each value once a number, a size, a word, a line with a code, and a sentence. */
function* examples(text: string): Generator<string> {
  const parts = text.split('{}');
  const values = ['7', '1.5 GB', 'abc', 'Disk', 'Noticed at 7.'];
  const slots = Math.min(parts.length - 1, 4);
  for (let n = 0; n < values.length ** slots; n++) {
    yield parts.reduce((out, part, i) => out + values[Math.floor(n / values.length ** Math.min(i - 1, slots - 1)) % values.length] + part);
  }
}

/**
 * The title and the detail of every platform alert and condition the API writes: an object with a kind or key, a severity
 * and both. Severity HIGH and the like belong to the audit's root alerts, which are shown in English.
 */
function alertLines(): Array<{ at: string; text: string }> {
  const found: Array<{ at: string; text: string }> = [];
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile() || !/(?<!\.spec|\.d)\.ts$/.test(path)) continue;
    const code = readFileSync(path, 'utf8');
    if (!/severity: '(critical|warning)'/.test(code) || !/alert/i.test(code)) continue;
    const src = ts.createSourceFile(path, code, ts.ScriptTarget.ES2022, true);
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map(node.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(src), p.initializer]));
        if (props.has('severity') && !/'[A-Z]+'/.test(props.get('severity')!.getText(src)) && props.has('title') && (props.has('kind') || props.has('key'))) {
          for (const name of ['title', 'detail']) {
            const value = props.get(name);
            for (const text of value ? texts(value) : []) {
              const at = `${relative(SRC, path)}:${src.getLineAndCharacterOfPosition(value!.getStart(src)).line + 1}`;
              if (/[a-z]{3} /i.test(text)) found.push({ at, text });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return found;
}

describe('the lines of the operator console', () => {
  it('has a code for every alert and condition the API writes', () => {
    const lines = alertLines();
    expect(lines.length).toBeGreaterThan(60);
    expect(lines.filter(({ text }) => ![...examples(text)].some(codeOf)).map(({ at, text }) => `${at} ${text}`)).toEqual([]);
  });

  it('has a text for every code in the dashboard, with the same values', () => {
    const names = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))].sort();
    for (const [table, file] of [[CONSOLE_TEXTS, 'serverTexts'], [CAMPAIGN_ERRORS, 'serverErrors']] as const) {
      const catalog: Record<string, string> = JSON.parse(readFileSync(join(MESSAGES, `en/${file}.json`), 'utf8'));
      const wrong = table.filter(([code, text]) => {
        const used = names(catalog[code] ?? '', /\{(\w+)(?=[,}])/g);
        return !catalog[code] || used.join() !== names(text, /\{(\w+)(?:#|%|@!|@)?\}/g).join();
      });
      expect(wrong.map(([code]) => code)).toEqual([]);
    }
  });

  it('has a code for every name and note of the disk report, and for every component', () => {
    const source = readFileSync(join(SRC, 'modules/root-console/disk-usage.service.ts'), 'utf8');
    const lines = [...source.matchAll(/(?:label|note|hint): '([^']+)'/g)].map((m) => m[1]).concat(COMPONENT_IDS.map((id) => COMPONENT_LABELS[id]));
    expect(lines.length).toBeGreaterThan(25);
    expect(lines.filter((line) => !codeOf(line))).toEqual([]);
    expect(codeOf('3 buckets · buckets of active and deactivated projects')).toMatchObject({ code: 'DISK_BUCKETS_HINT', params: { count: 3 } });
  });

  it('reads the names inside a line as lines of their own', () => {
    expect(codeOf('Data volume at 91%')).toEqual({ code: 'ALERT_DISK_FULL', params: { disk: 'Data volume', percent: '91' }, nested: { disk: { code: 'DISK_DATA' } } });
    expect(codeOf('Capacity headroom is 3.5 %: about 12 more projects fit before pg_connections saturates')).toEqual({
      code: 'ALERT_HEADROOM',
      params: { percent: '3.5', projects: '12', resource: 'pg_connections' },
      nested: { resource: { code: 'RESOURCE_PG_CONNECTIONS' } },
    });
    expect(codeOf('Realtime is not responding')).toMatchObject({ code: 'INCIDENT_NOT_RESPONDING', nested: { component: { code: 'COMPONENT_REALTIME' } } });
    expect(codeOf('A point-in-time restore needs about 12.0 GB of scratch space and must leave 5.0 GB free, but only 3.5 GB is available on the data volume. The restore was refused before writing anything. The storage autopilot grows the volume when it runs low; check that it has.')).toMatchObject({
      params: { neededBytes: 12 * 1024 ** 3, reserveBytes: 5 * 1024 ** 3, availableBytes: 3.5 * 1024 ** 3 },
    });
  });

  it('gives no code to what another program or an operator wrote', () => {
    expect(consoleTextCodes(['Disk swap on db-2', 'x is not responding', 'Data volume grew automatically from 608 GB to 710 GB', null, 7])).toEqual({});
  });

  it('has a code for all the capacity advice, also inside an alert', () => {
    const resource = { key: 'disk', label: 'Disk', unit: 'GB', current: 90, ceiling: 100, target: 0.8, utilization: 0.9 };
    const advice = [
      ...recommendations({ bottleneck: 'disk', bottleneckAllAwake: 'disk', headroomProjects: 4, maxProjectsAllAwake: 20, currentProjects: 52, confidence: 0.2, perResource: [resource] } as unknown as ReturnType<typeof computeModel>),
      ...recommendations({ bottleneck: null, maxProjectsAllAwake: null, confidence: 1, perResource: [] } as unknown as ReturnType<typeof computeModel>),
    ];
    expect(advice).toHaveLength(5);
    expect(Object.keys(consoleTextCodes([advice.join('\n')]).textCodes ?? {})).toEqual(advice);
  });
});

describe('withCampaignErrorCodes', () => {
  it('adds the code beside a stored error and leaves the rest alone', () => {
    const failed = { id: 'a1', error: 'fal.ai returned no asset for flux.' };
    const other = { id: 'a2', error: 'socket hang up' };
    const campaign = { id: 'c1', error: 'Copywriting is unavailable: set ANTHROPIC_API_KEY to enable it.', assets: [failed, other] };
    expect(withCampaignErrorCodes(campaign)).toEqual({
      ...campaign,
      errorCode: { code: 'COPYWRITING_NOT_CONFIGURED' },
      assets: [{ ...failed, errorCode: { code: 'RENDERING_EMPTY', params: { model: 'flux' } } }, other],
    });
    expect(withCampaignErrorCodes({ id: 'c2', error: null, assets: [] })).toEqual({ id: 'c2', error: null, assets: [] });
  });
});

describe('answers of the console', () => {
  it('capacity: the advice and the names of the resources', async () => {
    const perResource = [{ key: 'disk', label: 'Disk' }];
    const controller = new CapacityController({
      overview: async () => ({ model: { perResource }, recommendations: ['Disk is above its target now (90 % of 100 GB).'] }),
      simulateNow: async () => ({ resources: perResource }),
    } as never);
    expect(Object.keys((await controller.overview()).textCodes ?? {})).toEqual(['Disk is above its target now (90 % of 100 GB).', 'Disk']);
    expect(await controller.simulate({} as never)).toEqual({ resources: perResource, textCodes: { Disk: { code: 'RESOURCE_DISK' } } });
  });

  it('reliability: components, incidents with their updates, and events', async () => {
    const incident = { title: 'API is not responding', updates: [{ text: 'Opened automatically: the probe failed for three consecutive minutes.' }] };
    const controller = new PlatformStatusController(
      {
        consoleStatus: async () => ({
          components: [{ label: 'API' }],
          probes: [{ probe: 'api', detail: 'no answer within 5000 ms' }, { probe: 'db', detail: 'ECONNREFUSED' }],
          componentOptions: [{ id: 'email', label: 'E-mail delivery' }],
          incidents: { open: [incident], recent: [] },
          maintenance: [{ title: 'Moving the database', updates: [] }],
          events: [{ title: 'PostgreSQL restarted' }],
        }),
      } as never,
      {} as never,
    );
    const status = await controller.consoleStatus();
    expect(status.probes).toEqual([
      { probe: 'api', detail: 'no answer within 5000 ms', detailCode: { code: 'PROBE_NO_ANSWER', params: { ms: 5000 } } },
      { probe: 'db', detail: 'ECONNREFUSED' },
    ]);
    expect(Object.values(status.textCodes ?? {}).map((c) => c.code)).toEqual([
      'COMPONENT_API',
      'COMPONENT_EMAIL',
      'INCIDENT_NOT_RESPONDING',
      'INCIDENT_OPENED',
      'ALERT_POSTGRES_RESTARTED',
    ]);
  });
});
