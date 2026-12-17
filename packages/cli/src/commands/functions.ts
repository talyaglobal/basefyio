import axios from 'axios';
import chalk from 'chalk';
import fs from 'fs';
import inquirer from 'inquirer';
import path from 'path';
import { apiClient, handleApiError } from '../lib/api.js';
import { getApiUrl, getLocalEnv, getProjectConfig, isLoggedIn } from '../lib/config.js';
import { resolveProjectId } from '../lib/backups.js';
import { createSpinner, error, info, printJson, printTable, success, warning } from '../lib/ui.js';
import {
  PackError,
  SCAFFOLD,
  SHARED_ARCHIVE_PREFIX,
  checkCronArg,
  checkTimezoneArg,
  formatStats,
  parseLevelArg,
  parseRetriesArg,
  parseSinceArg,
  METRICS_RANGES,
  findFunctionsRoot,
  findSharedDir,
  hasEntrypoint,
  listFunctionDirs,
  parsePayloadArg,
  planDownload,
  untarGz,
  chooseAuthMode,
  classifyInvokeResponse,
  encodeInvokeData,
  findSupabaseConfig,
  formatMappedError,
  freshLogs,
  mapControlPlaneError,
  packFunctionDir,
  parseEnvImport,
  parseHeaderArg,
  parseSecretArg,
  parseVerifyJwt,
  resolveFunctionDir,
  validateFunctionName,
  validateSecretName,
  type LogItem,
} from '../lib/functions.js';
import { GENERATED_FUNCTION_TEMPLATES } from '../lib/function-templates.generated.js';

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

/** Show the server's code and message; session problems and network errors keep the shared handling. */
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

function requireName(name: string): void {
  const problem = validateFunctionName(name);
  if (problem) {
    error(problem);
    process.exit(1);
  }
}

// ── new ───────────────────────────────────────────────────────────────────

export async function functionsNew(name: string, options: { dir?: string; template?: string }) {
  requireName(name);
  const template = options.template ? GENERATED_FUNCTION_TEMPLATES.find((t) => t.id === options.template) : null;
  if (options.template && !template) {
    error(`Unknown template "${options.template}". Templates: ${GENERATED_FUNCTION_TEMPLATES.map((t) => t.id).join(', ')}`);
    process.exit(1);
  }
  const root = options.dir ? path.resolve(options.dir) : path.resolve('basefyio', 'functions', name);
  const file = path.join(root, 'index.ts');
  if (fs.existsSync(file)) {
    error(`${path.relative(process.cwd(), file)} already exists.`);
    process.exit(1);
  }
  await fs.promises.mkdir(root, { recursive: true });
  await fs.promises.writeFile(file, template ? template.files[0].content : SCAFFOLD);
  success(`Created ${chalk.cyan(path.relative(process.cwd(), file) || file)}${template ? ` from the ${template.id} template` : ''}`);
  const required = template?.secrets.filter((x) => !x.optional) ?? [];
  if (required.length) {
    console.log(chalk.gray('  It reads these secrets; set them with:'));
    for (const sec of required) console.log(chalk.gray(`    basefyio functions secrets set ${sec.name}=...   ${sec.help}`));
  }
  const auth = template && template.authMode !== 'key' ? ` --auth ${template.authMode}` : '';
  console.log(chalk.gray(`  Deploy it with:  basefyio functions deploy ${name}${auth}`));
}

// ── deploy ────────────────────────────────────────────────────────────────

export interface DeployOptions extends CommonOptions {
  auth?: string;
  verifyJwt?: boolean; // commander: --no-verify-jwt sets false
  activate?: boolean; // commander: --no-activate sets false
  dir?: string;
}

export async function functionsDeploy(nameArg: string | undefined, options: DeployOptions) {
  // No name: every function of the project's functions directory (or of --dir when it holds functions).
  if (!nameArg) {
    const root = await findFunctionsRoot(process.cwd(), options.dir);
    const isOne = options.dir ? await hasEntrypoint(path.resolve(options.dir)) : false;
    if (!isOne) {
      if (!root) return fail(new PackError('No functions directory (basefyio/functions or supabase/functions). Give a function name or --dir.'));
      return deployAll(root, options);
    }
  }
  const ok = await deployOne(nameArg, options, {});
  if (!ok) process.exit(1);
}

async function deployAll(root: string, options: DeployOptions) {
  let listed;
  try {
    listed = await listFunctionDirs(root);
  } catch (err) {
    return fail(err);
  }
  for (const s of listed.skipped) warning(`Skipped ${s.name}: ${s.reason}`);
  if (!listed.functions.length) return fail(new PackError(`No functions in ${path.relative(process.cwd(), root) || root}.`));
  info(`Deploying ${listed.functions.length} function(s) from ${path.relative(process.cwd(), root) || root}: ${listed.functions.map((f) => f.name).join(', ')}`);
  const id = await projectId(options.project);
  const failed: string[] = [];
  for (const f of listed.functions) {
    const ok = await deployOne(f.name, { ...options, dir: f.dir }, { projectId: id, keepGoing: true });
    if (!ok) failed.push(f.name);
  }
  if (failed.length) {
    error(`${failed.length} of ${listed.functions.length} failed: ${failed.join(', ')}`);
    process.exit(1);
  }
  success(`All ${listed.functions.length} functions deployed`);
}

/** Deploy one function; false when it failed (with keepGoing the error is printed and the caller goes on). */
async function deployOne(nameArg: string | undefined, options: DeployOptions, ctx: { projectId?: string; keepGoing?: boolean }): Promise<boolean> {
  const stop = async (err: unknown): Promise<false> => {
    if (!ctx.keepGoing) await fail(err);
    if (err instanceof PackError) error(err.message);
    else if (axios.isAxiosError(err) && err.response) error(formatMappedError(mapControlPlaneError(err.response.status, err.response.data)));
    else error((err as Error)?.message ?? String(err));
    return false;
  };
  let target: { dir: string; name: string };
  let packed;
  let auth;
  try {
    target = await resolveFunctionDir({ cwd: process.cwd(), name: nameArg, dir: options.dir });
    const problem = validateFunctionName(target.name);
    if (problem) throw new PackError(problem);
    const toml = await findSupabaseConfig(target.dir);
    const configVerifyJwt = toml ? parseVerifyJwt(toml)[target.name] : undefined;
    auth = chooseAuthMode({ auth: options.auth, verifyJwt: options.verifyJwt, configVerifyJwt });
    packed = await packFunctionDir(target.dir, { sharedDir: await findSharedDir(target.dir) });
  } catch (err) {
    return stop(err);
  }
  for (const w of packed.warnings) warning(w);
  if (packed.skipped.length) info(`Left out (never uploaded): ${packed.skipped.join(', ')}. Use  basefyio functions secrets  for values.`);
  if (auth.authMode) {
    const from = auth.source === 'config.toml' ? ' (verify_jwt = false in supabase/config.toml)' : '';
    info(`Access: ${auth.authMode}${from}`);
  }
  const shared = packed.files.filter((f) => f.startsWith(SHARED_ARCHIVE_PREFIX)).length;

  const id = ctx.projectId ?? (await projectId(options.project));
  const spinner = createSpinner(
    `Deploying ${target.name} (${packed.files.length - shared} files${shared ? ` + ${shared} shared` : ''}, ${packed.archive.length} bytes)…`,
  );
  try {
    const out = await apiClient.deployFunction(id, target.name, packed.archive, {
      activate: options.activate,
      authMode: auth.authMode,
    });
    spinner.stop();
    if (options.json) {
      printJson(out);
    }
    const v = out.version;
    if (v.status !== 'READY') {
      error(`${target.name}: version ${v.number} ${v.status === 'FAILED' ? 'failed to build' : `is ${v.status}`}.`);
      if (v.buildLog) console.error(chalk.gray(v.buildLog));
      return false;
    }
    if (options.json) return true;
    if (out.function.activeVersion === v.number) {
      success(`Deployed ${chalk.cyan(target.name)} version ${v.number} and activated it`);
    } else {
      success(`Deployed ${chalk.cyan(target.name)} version ${v.number} (not activated)`);
      console.log(chalk.gray(`  Activate it with:  basefyio functions rollback ${target.name} ${v.number}`));
    }
    if (v.buildLog && /static file|deno\.lock/.test(v.buildLog)) console.log(chalk.gray(`  ${v.buildLog.split('\n')[0]}`));
    console.log(chalk.gray(`  Access: ${out.function.authMode}   Path: ${out.function.path ?? `/functions/v1/${target.name}`}`));
    return true;
  } catch (err) {
    spinner.fail(`Deploy of ${target.name} failed`);
    return stop(err);
  }
}

// ── download ──────────────────────────────────────────────────────────────

export async function functionsDownload(name: string, options: CommonOptions & { version?: string; dir?: string; force?: boolean }) {
  requireName(name);
  const id = await projectId(options.project);
  let version: number;
  try {
    if (options.version !== undefined) {
      version = Number(options.version);
      if (!Number.isInteger(version) || version < 1) throw new PackError('--version must be a positive whole number.');
    } else {
      const fn = await apiClient.getFunction(id, name);
      if (!fn.activeVersion) throw new PackError(`${name} has no active version; pass --version <n> (see  basefyio functions versions ${name}).`);
      version = fn.activeVersion;
    }
  } catch (err) {
    return fail(err);
  }
  const root = (await findFunctionsRoot(process.cwd())) ?? path.resolve('basefyio', 'functions');
  const dir = options.dir ? path.resolve(options.dir) : path.join(root, name);
  try {
    const files = untarGz(await apiClient.downloadFunctionSource(id, name, version));
    const plan = await planDownload(files, dir);
    if (plan.conflicts.length && !options.force) {
      error(`${plan.conflicts.length} file(s) differ from the download; nothing was written. Pass --force to overwrite:`);
      for (const c of plan.conflicts.slice(0, 20)) console.error(chalk.gray(`  ${path.relative(process.cwd(), c)}`));
      process.exit(1);
    }
    for (const w of plan.writes) {
      await fs.promises.mkdir(path.dirname(w.target), { recursive: true });
      await fs.promises.writeFile(w.target, w.data);
    }
    const shared = plan.writes.filter((w) => w.shared).length;
    success(
      `Downloaded ${chalk.cyan(name)} version ${version} to ${path.relative(process.cwd(), dir) || dir} (${plan.writes.length} written${shared ? `, ${shared} in ../_shared` : ''}${plan.same.length ? `, ${plan.same.length} unchanged` : ''})`,
    );
  } catch (err) {
    await fail(err);
  }
}

// ── schedules ─────────────────────────────────────────────────────────────

export async function functionsScheduleList(name: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const list = await apiClient.listFunctionSchedules(id, name);
    if (options.json) return printJson(list);
    if (!list.length) return info(`No schedules. Add one with:  basefyio functions schedule add ${name} "*/15 * * * *"`);
    printTable(
      ['Id', 'Cron', 'Time zone', 'Retries', 'Enabled', 'Next run', 'Last run', 'Last status'],
      list.map((s) => [
        s.id,
        s.cron,
        s.timezone ?? 'UTC',
        String(s.maxRetries ?? 0),
        s.enabled ? 'yes' : 'no',
        s.retryAt ? `${s.nextRunAt ?? '-'} (retry ${s.retryAt})` : s.nextRunAt ?? '-',
        s.lastRunAt ?? '-',
        s.lastError ? `${s.lastStatus ?? '-'}: ${s.lastError.slice(0, 60)}` : s.lastStatus ?? '-',
      ]),
    );
  } catch (err) {
    await fail(err);
  }
}

export async function functionsScheduleAdd(
  name: string,
  cron: string,
  options: CommonOptions & { payload?: string; disabled?: boolean; timezone?: string; retries?: string },
) {
  let body: { cron: string; payload?: unknown; enabled?: boolean; timezone?: string; maxRetries?: number };
  try {
    body = { cron: checkCronArg(cron) };
    if (options.timezone !== undefined) body.timezone = checkTimezoneArg(options.timezone);
    if (options.retries !== undefined) body.maxRetries = parseRetriesArg(options.retries);
    const payload = parsePayloadArg(options.payload);
    if (payload !== undefined) body.payload = payload;
    if (options.disabled) body.enabled = false;
  } catch (err) {
    return fail(err);
  }
  const id = await projectId(options.project);
  try {
    const s = await apiClient.createFunctionSchedule(id, name, body);
    if (options.json) return printJson(s);
    success(`Schedule ${chalk.cyan(s.id)} added: ${s.cron} (${s.timezone ?? 'UTC'})${s.maxRetries ? `, ${s.maxRetries} retries` : ''}${s.enabled ? `, next run ${s.nextRunAt ?? '-'}` : ', disabled'}`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsScheduleUpdate(
  name: string,
  scheduleId: string,
  options: CommonOptions & { cron?: string; payload?: string; enable?: boolean; disable?: boolean; timezone?: string; retries?: string },
) {
  const body: { cron?: string; payload?: unknown; enabled?: boolean; timezone?: string; maxRetries?: number } = {};
  try {
    if (options.enable && options.disable) throw new PackError('Pass --enable or --disable, not both.');
    if (options.cron !== undefined) body.cron = checkCronArg(options.cron);
    if (options.timezone !== undefined) body.timezone = checkTimezoneArg(options.timezone);
    if (options.retries !== undefined) body.maxRetries = parseRetriesArg(options.retries);
    const payload = parsePayloadArg(options.payload);
    if (payload !== undefined) body.payload = payload;
    if (options.enable) body.enabled = true;
    if (options.disable) body.enabled = false;
    if (!Object.keys(body).length) throw new PackError('Nothing to change: pass --cron, --timezone, --retries, --payload, --enable or --disable.');
  } catch (err) {
    return fail(err);
  }
  const id = await projectId(options.project);
  try {
    const s = await apiClient.updateFunctionSchedule(id, name, scheduleId, body);
    if (options.json) return printJson(s);
    success(`Schedule ${chalk.cyan(s.id)}: ${s.cron} (${s.timezone ?? 'UTC'}), ${s.enabled ? `next run ${s.nextRunAt ?? '-'}` : 'disabled'}`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsScheduleRun(name: string, scheduleId: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const r = await apiClient.runFunctionSchedule(id, name, scheduleId);
    if (options.json) return printJson(r);
    success(`Run of schedule ${chalk.cyan(scheduleId)} started; follow it with:  basefyio functions logs ${name} --follow`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsScheduleRemove(name: string, scheduleId: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    await apiClient.deleteFunctionSchedule(id, name, scheduleId);
    success(`Schedule ${chalk.cyan(scheduleId)} removed`);
  } catch (err) {
    await fail(err);
  }
}

// ── list / delete / versions / rollback ───────────────────────────────────

export async function functionsList(options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const list = await apiClient.listFunctions(id);
    if (options.json) return printJson(list);
    if (!list.length) return info('No functions yet. Create one with:  basefyio functions new <name>');
    printTable(
      ['Name', 'Access', 'Version', 'Enabled', 'Updated'],
      list.map((f) => [f.slug, f.authMode, f.activeVersion ? String(f.activeVersion) : '-', f.enabled ? 'yes' : 'no', f.updatedAt ?? '']),
    );
  } catch (err) {
    await fail(err);
  }
}

export async function functionsDelete(name: string, options: CommonOptions & { force?: boolean }) {
  const id = await projectId(options.project);
  if (!options.force) {
    const { ok } = await inquirer.prompt([
      { type: 'confirm', name: 'ok', default: false, message: `Delete function "${name}" and all its versions? There is no undo.` },
    ]);
    if (!ok) return info('Nothing deleted');
  }
  try {
    await apiClient.deleteFunction(id, name);
    success(`Function ${chalk.cyan(name)} deleted`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsVersions(name: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const versions = await apiClient.listFunctionVersions(id, name);
    if (options.json) return printJson(versions);
    if (!versions.length) return info('No versions yet.');
    printTable(
      ['Version', 'Status', 'Active', 'Files', 'Created'],
      versions.map((v) => [String(v.number), v.status, v.active ? 'yes' : '', String(v.fileCount ?? ''), v.createdAt ?? '']),
    );
  } catch (err) {
    await fail(err);
  }
}

export async function functionsRollback(name: string, version: string, options: CommonOptions) {
  const n = Number(version);
  if (!Number.isInteger(n) || n < 1) {
    error('The version must be a positive whole number (see  basefyio functions versions <name>).');
    process.exit(1);
  }
  const id = await projectId(options.project);
  try {
    await apiClient.activateFunctionVersion(id, name, n);
    success(`${chalk.cyan(name)} now runs version ${n}`);
  } catch (err) {
    await fail(err);
  }
}

// ── invoke ────────────────────────────────────────────────────────────────

export interface InvokeOptions {
  data?: string;
  method?: string;
  header?: string[];
  key?: string;
  json?: boolean;
  /** Ask for an asynchronous run: 202 with an invocation id (see  basefyio functions invocation <id>). */
  async?: boolean;
}

export async function functionsInvoke(name: string, options: InvokeOptions) {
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
  const apiBase = (env.BASEFYIO_API_URL || process.env.BASEFYIO_API_URL || getApiUrl()).replace(/\/+$/, '').replace(/\/api$/, '');
  const segments = name.split('/');
  if (!name || segments.some((s) => s === '' || s === '.' || s === '..') || /[?#]/.test(name)) {
    error('The function name must not be empty, contain ? or #, or have an empty, "." or ".." segment.');
    process.exit(1);
  }
  const method = (options.method ?? 'POST').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    error('--method must be GET, POST, PUT, PATCH or DELETE.');
    process.exit(1);
  }
  const headers: Record<string, string> = {};
  try {
    for (const h of options.header ?? []) {
      const [k, v] = parseHeaderArg(h);
      headers[k] = v;
    }
  } catch (err) {
    return fail(err);
  }
  const { body, contentType } = encodeInvokeData(options.data);
  if (contentType && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'apikey') delete headers[k];
  headers.apikey = key;
  if (options.async) {
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'prefer') delete headers[k];
    headers.Prefer = 'respond-async';
  }

  const url = `${apiBase}/api/functions/v1/${segments.map(encodeURIComponent).join('/')}`;
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { method, headers, body: body ?? undefined, signal: AbortSignal.timeout(150_000) });
    text = await res.text();
  } catch (err: any) {
    error(`No response: ${err?.name === 'TimeoutError' ? 'the call timed out after 150 s' : err?.message || err}`);
    process.exit(1);
  }
  const out = classifyInvokeResponse(res.status, res.headers, text);
  if (options.json) {
    printJson({ status: res.status, kind: out.kind, headers: Object.fromEntries(res.headers.entries()), body: text });
    if (out.kind !== 'ok') process.exit(1);
    return;
  }
  if (out.kind === 'relay') {
    error(`${out.code ? `${out.code}: ` : ''}${out.message} (HTTP ${out.status})`);
    process.exit(1);
  }
  const pretty = (() => {
    if (!/json/i.test(res.headers.get('content-type') ?? '') || !text) return text;
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  })();
  if (out.kind === 'http') {
    error(`The function answered HTTP ${out.status}`);
    if (pretty) console.error(pretty);
    process.exit(1);
  }
  console.log(chalk.gray(`HTTP ${out.status}`));
  if (pretty) console.log(pretty);
  if (options.async && out.status !== 202) {
    warning('The call ran synchronously: asynchronous calls are not switched on for this server.');
  } else if (options.async) {
    const id = (() => {
      try {
        return String(JSON.parse(text).id ?? '');
      } catch {
        return '';
      }
    })();
    if (id) info(`Queued. Follow it with:  basefyio functions invocation ${id}${which === 'service' ? ' --key service' : ''}`);
  }
}

// ── logs ──────────────────────────────────────────────────────────────────

function printLog(item: LogItem): void {
  const level = item.level === 'error' ? chalk.red(item.level) : item.level === 'warn' ? chalk.yellow(item.level) : chalk.gray(item.level);
  console.log(`${chalk.gray(item.ts)} ${level.padEnd(5)} ${item.message}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LogsOptions extends CommonOptions {
  follow?: boolean;
  tail?: boolean;
  invocation?: string;
  limit?: string;
  level?: string;
  search?: string;
  since?: string;
}

export async function functionsLogs(name: string, options: LogsOptions) {
  const limit = options.limit ? Number(options.limit) : 200;
  if (!Number.isInteger(limit) || limit < 1) {
    error('--limit must be a positive whole number.');
    process.exit(1);
  }
  let level: string | undefined;
  let since: string | undefined;
  try {
    if (options.level) level = parseLevelArg(options.level);
    if (options.search !== undefined && options.search.length > 200) throw new PackError('--search is at most 200 characters.');
    if (options.since) since = parseSinceArg(options.since);
  } catch (err) {
    return fail(err);
  }
  const follow = options.follow || options.tail;
  const id = await projectId(options.project);
  const seen = new Set<string>();
  const filters = { level, q: options.search || undefined, invocationId: options.invocation };
  let after: string | undefined;
  let warnedDropped = 0;
  try {
    // First page by time (the last hour unless --since); then, when following, by id: the server's tail cursor,
    // which also catches lines that arrive a moment late.
    let page = await apiClient.getFunctionLogs(id, name, { limit, since, ...filters });
    for (;;) {
      const items = freshLogs(page.items ?? [], seen);
      if (options.json) for (const it of items) console.log(JSON.stringify(it));
      else for (const it of items) printLog(it);
      if (page.dropped && page.dropped > warnedDropped && !options.json) {
        warning(`${page.dropped - warnedDropped} log line(s) were dropped by the server today (daily limit).`);
        warnedDropped = page.dropped;
      }
      const top = page.nextAfter ?? (page.items?.length ? page.items.reduce((m, i) => (BigInt(i.id) > BigInt(m) ? i.id : m), page.items[0].id) : undefined);
      if (top) after = top;
      if (!follow) {
        if (!items.length && !options.json) info('No log lines.');
        return;
      }
      await sleep(2000);
      page = after ? await apiClient.getFunctionLogs(id, name, { limit, after, ...filters }) : await apiClient.getFunctionLogs(id, name, { limit, since: new Date(Date.now() - 15_000).toISOString(), ...filters });
    }
  } catch (err) {
    await fail(err);
  }
}

// ── stats ─────────────────────────────────────────────────────────────────

export async function functionsStats(name: string, options: CommonOptions & { range?: string }) {
  const range = options.range ?? '24h';
  if (!(METRICS_RANGES as readonly string[]).includes(range)) {
    error(`--range must be one of ${METRICS_RANGES.join(', ')}.`);
    process.exit(1);
  }
  const id = await projectId(options.project);
  try {
    const m = await apiClient.getFunctionMetrics(id, name, range);
    if (options.json) return printJson(m);
    printTable(['Figure', 'Value'], formatStats(m));
    console.log(chalk.gray(`\n${m.from} to ${m.to}. Calls are kept 14 days. Charts: the Metrics tab of the function in the dashboard.`));
  } catch (err) {
    await fail(err);
  }
}

// ── secrets ───────────────────────────────────────────────────────────────

export async function functionsSecretsList(options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    const list = await apiClient.listFunctionSecrets(id);
    if (options.json) return printJson(list);
    if (!list.length) return info('No function secrets. Add one with:  basefyio functions secrets set NAME=value');
    printTable(['Name', 'Digest', 'Updated'], list.map((s) => [s.name, (s.digest ?? '').slice(0, 12), s.updatedAt ?? '']));
    console.log(chalk.gray('\nValues are never shown.'));
  } catch (err) {
    await fail(err);
  }
}

async function sendSecrets(options: CommonOptions, secrets: Record<string, string>): Promise<void> {
  const id = await projectId(options.project);
  try {
    await apiClient.setFunctionSecrets(id, secrets);
    const names = Object.keys(secrets);
    success(`Set ${names.length} function secret(s): ${names.map((n) => chalk.cyan(n)).join(', ')}`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsSecretsSet(pairs: string[], options: CommonOptions) {
  const secrets: Record<string, string> = {};
  try {
    for (const arg of pairs) {
      const { name, value } = parseSecretArg(arg);
      const problem = validateSecretName(name);
      if (problem) throw new PackError(problem);
      secrets[name] = value;
    }
  } catch (err) {
    return fail(err);
  }
  await sendSecrets(options, secrets);
}

export async function functionsSecretsUnset(name: string, options: CommonOptions) {
  const id = await projectId(options.project);
  try {
    await apiClient.unsetFunctionSecret(id, name);
    success(`Function secret ${chalk.cyan(name)} removed`);
  } catch (err) {
    await fail(err);
  }
}

export async function functionsSecretsImport(options: CommonOptions & { envFile?: string }) {
  if (!options.envFile) {
    error('Pass --env-file <path>.');
    process.exit(1);
  }
  let text: string;
  try {
    text = await fs.promises.readFile(options.envFile, 'utf8');
  } catch {
    error(`Cannot read ${options.envFile}`);
    process.exit(1);
  }
  const { secrets, skipped } = parseEnvImport(text);
  for (const s of skipped) warning(`Skipped ${s.name}: ${s.reason}`);
  if (!Object.keys(secrets).length) {
    error('Nothing to import.');
    process.exit(1);
  }
  await sendSecrets(options, secrets);
}
