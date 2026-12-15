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

export async function functionsNew(name: string, options: { dir?: string }) {
  requireName(name);
  const root = options.dir ? path.resolve(options.dir) : path.resolve('basefyio', 'functions', name);
  const file = path.join(root, 'index.ts');
  if (fs.existsSync(file)) {
    error(`${path.relative(process.cwd(), file)} already exists.`);
    process.exit(1);
  }
  await fs.promises.mkdir(root, { recursive: true });
  await fs.promises.writeFile(file, SCAFFOLD);
  success(`Created ${chalk.cyan(path.relative(process.cwd(), file) || file)}`);
  console.log(chalk.gray(`  Deploy it with:  basefyio functions deploy ${name}`));
}

// ── deploy ────────────────────────────────────────────────────────────────

export interface DeployOptions extends CommonOptions {
  auth?: string;
  verifyJwt?: boolean; // commander: --no-verify-jwt sets false
  activate?: boolean; // commander: --no-activate sets false
  dir?: string;
}

export async function functionsDeploy(nameArg: string | undefined, options: DeployOptions) {
  let target: { dir: string; name: string };
  let packed;
  let auth;
  try {
    target = await resolveFunctionDir({ cwd: process.cwd(), name: nameArg, dir: options.dir });
    requireName(target.name);
    const toml = await findSupabaseConfig(target.dir);
    const configVerifyJwt = toml ? parseVerifyJwt(toml)[target.name] : undefined;
    auth = chooseAuthMode({ auth: options.auth, verifyJwt: options.verifyJwt, configVerifyJwt });
    packed = await packFunctionDir(target.dir);
  } catch (err) {
    return fail(err);
  }
  for (const w of packed.warnings) warning(w);
  if (packed.skipped.length) info(`Left out (never uploaded): ${packed.skipped.join(', ')}. Use  basefyio functions secrets  for values.`);
  if (auth.authMode) {
    const from = auth.source === 'config.toml' ? ' (verify_jwt = false in supabase/config.toml)' : '';
    info(`Access: ${auth.authMode}${from}`);
  }

  const id = await projectId(options.project);
  const spinner = createSpinner(`Deploying ${target.name} (${packed.files.length} files, ${packed.archive.length} bytes)…`);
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
      error(`Version ${v.number} ${v.status === 'FAILED' ? 'failed to build' : `is ${v.status}`}.`);
      if (v.buildLog) console.error(chalk.gray(v.buildLog));
      process.exit(1);
    }
    if (options.json) return;
    if (out.function.activeVersion === v.number) {
      success(`Deployed ${chalk.cyan(target.name)} version ${v.number} and activated it`);
    } else {
      success(`Deployed ${chalk.cyan(target.name)} version ${v.number} (not activated)`);
      console.log(chalk.gray(`  Activate it with:  basefyio functions rollback ${target.name} ${v.number}`));
    }
    console.log(chalk.gray(`  Access: ${out.function.authMode}   Path: ${out.function.path ?? `/functions/v1/${target.name}`}`));
  } catch (err) {
    spinner.fail('Deploy failed');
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
}

// ── logs ──────────────────────────────────────────────────────────────────

function printLog(item: LogItem): void {
  const level = item.level === 'error' ? chalk.red(item.level) : item.level === 'warn' ? chalk.yellow(item.level) : chalk.gray(item.level);
  console.log(`${chalk.gray(item.ts)} ${level.padEnd(5)} ${item.message}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function functionsLogs(
  name: string,
  options: CommonOptions & { tail?: boolean; invocation?: string; limit?: string },
) {
  const id = await projectId(options.project);
  const limit = options.limit ? Number(options.limit) : 200;
  if (!Number.isInteger(limit) || limit < 1) {
    error('--limit must be a positive whole number.');
    process.exit(1);
  }
  const seen = new Set<string>();
  let since: string | undefined;
  try {
    for (;;) {
      const page = await apiClient.getFunctionLogs(id, name, { limit, since, invocationId: options.invocation });
      const items = freshLogs(page.items ?? [], seen);
      if (options.json) for (const it of items) console.log(JSON.stringify(it));
      else for (const it of items) printLog(it);
      if (page.dropped && !options.json) warning(`${page.dropped} log line(s) were dropped by the server.`);
      if (page.items?.length) since = page.items[page.items.length - 1].ts;
      if (!options.tail) {
        if (!items.length && !options.json) info('No log lines.');
        return;
      }
      await sleep(2000);
    }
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
