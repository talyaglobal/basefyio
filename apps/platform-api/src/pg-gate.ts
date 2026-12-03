/**
 * Entry point of the database gate sidecar: `node dist/pg-gate`. Same image as the API, separate
 * container; never started by the API itself. See docs/ops/network-restrictions.md.
 *
 *   PG_GATE_LISTEN_PORT     6433
 *   PG_GATE_UPSTREAM        127.0.0.1:6432   (the pooler in the same pod)
 *   PG_GATE_CERT / _KEY     /etc/pgbouncer/server.crt, /etc/pgbouncer/server.key
 *   PG_GATE_RULES_FILE      /etc/pgbouncer/gate-rules.json (written by the API when PGBOUNCER_GATE_RULES=true)
 *   PG_GATE_REQUIRE_PROXY   true (refuse a connection that does not start with a PROXY header)
 */
import { readFileSync, statSync } from 'fs';
import { GateRulesFile, parseGateRules } from './modules/network-restrictions/gate/gate-rules';
import { startGate } from './modules/network-restrictions/gate/gate-server';

const env = process.env;
const rulesPath = env.PG_GATE_RULES_FILE || '/etc/pgbouncer/gate-rules.json';
const [upHost, upPort] = (env.PG_GATE_UPSTREAM || '127.0.0.1:6432').split(':');
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

let rules: GateRulesFile | null = null;
let rulesMtime = 0;
function reloadRules() {
  try {
    const st = statSync(rulesPath);
    if (st.mtimeMs === rulesMtime) return;
    const parsed = parseGateRules(readFileSync(rulesPath, 'utf8'));
    if (!parsed) return log(`pg-gate: ${rulesPath} is not a valid rules file; keeping the previous rules`);
    rules = parsed;
    rulesMtime = st.mtimeMs;
    log(`pg-gate: rules loaded (${Object.keys(parsed.databases).length} restricted database(s))`);
  } catch (err: any) {
    if (!rules) log(`pg-gate: no rules yet (${err?.code ?? err?.message}); refusing connections until they exist`);
  }
}
reloadRules();
setInterval(reloadRules, 5000).unref();

const server = startGate({
  listenPort: parseInt(env.PG_GATE_LISTEN_PORT || '6433', 10),
  upstreamHost: upHost,
  upstreamPort: parseInt(upPort || '6432', 10),
  cert: readFileSync(env.PG_GATE_CERT || '/etc/pgbouncer/server.crt'),
  key: readFileSync(env.PG_GATE_KEY || '/etc/pgbouncer/server.key'),
  rules: () => rules,
  requireProxyHeader: env.PG_GATE_REQUIRE_PROXY !== 'false',
  log,
});
server.on('listening', () => log(`pg-gate: listening on ${env.PG_GATE_LISTEN_PORT || '6433'}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
