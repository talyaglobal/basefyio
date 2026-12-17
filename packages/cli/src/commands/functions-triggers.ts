/**
 * `basefyio functions triggers ...`: event triggers of a function (row changes, storage objects, auth users), their
 * delivery log, dead letters and "run again"; and `basefyio functions invocation <id>` for asynchronous calls.
 */
import axios from 'axios';
import chalk from 'chalk';
import { apiClient, handleApiError } from '../lib/api.js';
import { getApiUrl, getLocalEnv, getProjectConfig, isLoggedIn } from '../lib/config.js';
import { resolveProjectId } from '../lib/backups.js';
import { PackError, formatMappedError, mapControlPlaneError } from '../lib/functions.js';
import { buildTriggerBody, parseEventsArg, parseMaxAttemptsArg, parseStatusArg, triggerTarget, type TriggerSourceArg } from '../lib/functions-triggers.js';
import { error, info, printJson, printTable, success } from '../lib/ui.js';

interface CommonOptions {
  project?: string;
  json?: boolean;
}

async function projectId(flag?: string): Promise<string> {
  if (!isLoggedIn()) {
    error('Not logged in. Run:  basefyio login');
    process.exit(1);
  }
  const [config, env] = await Promise.all([getProjectConfig(), getLocalEnv()]);
  try {
    return resolveProjectId({ flag, config, env });
  } catch (err: any) {
    error(err.message);
    process.exit(1);
  }
}

async function fail(err: unknown): Promise<never> {
  if (err instanceof PackError) {
    error(err.message);
    process.exit(1);
  }
  if (axios.isAxiosError(err) && err.response && err.response.status !== 401) {
    error(formatMappedError(mapControlPlaneError(err.response.status, err.response.data)));
    process.exit(1);
  }
  return handleApiError(err);
}

function stateCell(t: { enabled: boolean; state: string; circuit?: { open: boolean } }): string {
  if (!t.enabled) return 'disabled';
  if (t.circuit?.open) return chalk.yellow('paused (failing)');
  if (t.state === 'error') return chalk.red('error');
  return t.state;
}

export async function triggersList(name: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const list = await apiClient.listFunctionTriggers(id, name);
    if (options.json) return printJson(list);
    if (!list.length) return info(`No triggers. Add one with:  basefyio functions triggers add ${name} database orders --events insert`);
    printTable(
      ['Id', 'Source', 'Watches', 'Events', 'State', 'Attempts', 'Last event'],
      list.map((t) => [t.id, t.source, triggerTarget(t), t.events.join(','), stateCell(t), String(t.maxAttempts), t.lastEventAt ?? '-']),
    );
    for (const t of list) if (t.state === 'error' && t.stateReason) console.log(chalk.red(`  ${t.id}: ${t.stateReason}`));
  } catch (err) {
    await fail(err);
  }
}

export async function triggersAdd(
  name: string,
  source: string,
  target: string | undefined,
  options: CommonOptions & { events?: string; maxAttempts?: string; disabled?: boolean },
) {
  let body;
  try {
    body = buildTriggerBody(source, target, options);
  } catch (err) {
    return fail(err);
  }
  const id = await projectId(options.project);
  try {
    const t = await apiClient.createFunctionTrigger(id, name, body as unknown as Record<string, unknown>);
    if (options.json) return printJson(t);
    success(`Trigger ${chalk.cyan(t.id)} added: ${t.source} ${triggerTarget(t)} (${t.events.join(', ')})${t.enabled ? '' : ', disabled'}`);
  } catch (err) {
    await fail(err);
  }
}

export async function triggersUpdate(
  name: string,
  triggerId: string,
  options: CommonOptions & { events?: string; maxAttempts?: string; enable?: boolean; disable?: boolean },
) {
  const id = await projectId(options.project);
  try {
    if (options.enable && options.disable) throw new PackError('Pass --enable or --disable, not both.');
    const body: { events?: string[]; enabled?: boolean; maxAttempts?: number } = {};
    if (options.events !== undefined) {
      // The events allowed depend on the trigger's source, so read it first.
      const t = (await apiClient.listFunctionTriggers(id, name)).find((x) => x.id === triggerId);
      if (!t) throw new PackError(`No trigger ${triggerId} on ${name}.`);
      body.events = parseEventsArg(t.source as TriggerSourceArg, options.events);
    }
    const attempts = parseMaxAttemptsArg(options.maxAttempts);
    if (attempts !== undefined) body.maxAttempts = attempts;
    if (options.enable) body.enabled = true;
    if (options.disable) body.enabled = false;
    if (!Object.keys(body).length) throw new PackError('Nothing to change: pass --events, --max-attempts, --enable or --disable.');
    const t = await apiClient.updateFunctionTrigger(id, name, triggerId, body);
    if (options.json) return printJson(t);
    success(`Trigger ${chalk.cyan(t.id)}: ${t.events.join(', ')}, ${t.enabled ? t.state : 'disabled'}`);
  } catch (err) {
    await fail(err);
  }
}

export async function triggersRemove(name: string, triggerId: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    await apiClient.deleteFunctionTrigger(id, name, triggerId);
    success(`Trigger ${chalk.cyan(triggerId)} removed`);
  } catch (err) {
    await fail(err);
  }
}

export async function triggersEvents(name: string, options: CommonOptions & { status?: string; trigger?: string; limit?: string; before?: string }) {
  const id = await projectId(options.project);
  try {
    const status = parseStatusArg(options.status);
    const limit = options.limit === undefined ? undefined : Number(options.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) throw new PackError('--limit must be a whole number from 1 to 200.');
    const list = await apiClient.listFunctionEvents(id, name, { status, trigger: options.trigger, limit, before: options.before });
    if (options.json) return printJson(list);
    if (!list.length) return info(status ? `No ${status} events.` : 'No events yet.');
    printTable(
      ['Id', 'Type', 'Status', 'Attempts', 'Last HTTP', 'Next attempt', 'Created'],
      list.map((e) => [
        e.id,
        e.type,
        e.status === 'dead' ? chalk.red('dead') : e.status,
        `${e.attempts}/${e.maxAttempts}`,
        e.lastHttpStatus ? String(e.lastHttpStatus) : '-',
        e.status === 'pending' ? e.nextAttemptAt ?? '-' : '-',
        e.createdAt,
      ]),
    );
    if (list.some((e) => e.status === 'dead')) info(`Run them again with:  basefyio functions triggers retry ${name} --dead`);
  } catch (err) {
    await fail(err);
  }
}

export async function triggersEvent(name: string, eventId: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const e = await apiClient.getFunctionEvent(id, name, eventId);
    if (options.json) return printJson(e);
    console.log(`${chalk.cyan(e.id)}  ${e.type}  ${e.status}  attempts ${e.attempts}/${e.maxAttempts}`);
    if (e.lastHttpStatus) console.log(`last HTTP ${e.lastHttpStatus}${e.lastInvocationId ? `, invocation ${e.lastInvocationId}` : ''}`);
    if (e.lastError) console.log(chalk.red(e.lastError));
    console.log(JSON.stringify(e.data, null, 2));
  } catch (err) {
    await fail(err);
  }
}

export async function triggersRetry(name: string, eventId: string | undefined, options: CommonOptions & { dead?: boolean }) {
  const id = await projectId(options.project);
  try {
    if (!eventId && !options.dead) throw new PackError('Pass an event id, or --dead to run every dead event of this function again.');
    if (eventId && options.dead) throw new PackError('Pass an event id or --dead, not both.');
    const r = options.dead ? await apiClient.retryDeadFunctionEvents(id, name) : await apiClient.retryFunctionEvent(id, name, eventId!);
    if (options.json) return printJson(r);
    success(r.retried ? `${r.retried} event${r.retried === 1 ? '' : 's'} queued again` : 'Nothing to run again');
  } catch (err) {
    await fail(err);
  }
}

/** The state of an asynchronous call (`functions invoke --async`), read with the project key like the call itself. */
export async function functionsInvocation(invocationId: string, options: { key?: string; json?: boolean }) {
  const env = await getLocalEnv();
  const which = (options.key ?? 'anon').toLowerCase();
  if (which !== 'anon' && which !== 'service') {
    error('--key must be anon or service.');
    process.exit(1);
  }
  const keyName = which === 'service' ? 'BASEFYIO_SERVICE_KEY' : 'BASEFYIO_ANON_KEY';
  const key = env[keyName] || process.env[keyName];
  if (!key) {
    error(`${keyName} not found in .env. Run  basefyio link  in the project directory first.`);
    process.exit(1);
  }
  if (!/^[0-9a-f-]{36}$/i.test(invocationId)) {
    error('The invocation id is the "id" printed by  basefyio functions invoke --async.');
    process.exit(1);
  }
  const apiBase = (env.BASEFYIO_API_URL || process.env.BASEFYIO_API_URL || getApiUrl()).replace(/\/+$/, '').replace(/\/api$/, '');
  let res: Response;
  let body: any;
  try {
    res = await fetch(`${apiBase}/api/functions/v1/_invocations/${invocationId}`, { headers: { apikey: key }, signal: AbortSignal.timeout(30_000) });
    body = await res.json().catch(() => ({}));
  } catch (err: any) {
    error(`No response: ${err?.message || err}`);
    process.exit(1);
  }
  if (options.json) {
    printJson(body);
    if (!res.ok) process.exit(1);
    return;
  }
  if (!res.ok) {
    error(`${body?.code ? `${body.code}: ` : ''}${body?.message ?? `HTTP ${res.status}`}`);
    process.exit(1);
  }
  const color = body.status === 'succeeded' ? chalk.green : body.status === 'failed' ? chalk.red : chalk.yellow;
  console.log(`${chalk.cyan(body.id)}  ${color(body.status)}  attempts ${body.attempts ?? 0}${body.maxAttempts ? `/${body.maxAttempts}` : ''}`);
  if (body.lastHttpStatus) console.log(`last HTTP ${body.lastHttpStatus}`);
  if (body.lastError) console.log(chalk.red(body.lastError));
}
