#!/usr/bin/env node
/**
 * Guard for src/lib/upstream-json.ts, the loader every page uses to read live platform data
 * (status, changelog, plans, npm). It runs the real module against local servers and fails when
 *
 *   - an upstream that never answers, or that stops in the middle of the body, holds a caller
 *     longer than the budget (the `next build` stall "Failed to build /design ... took more than
 *     180 seconds" came from a call that waited past its abort signal, and from the renders
 *     queued behind it);
 *   - the loader goes through Next.js' fetch cache again (`next: { revalidate }` on the request),
 *     which is where that wait happens;
 *   - `next build` makes a request at all;
 *   - the short-lived cache or the single read in flight stops working (every render would then
 *     ask the API itself);
 *   - a visitor waits for the refresh of an answer that has just passed its lifetime, or an answer older
 *     than twice its lifetime is shown while the API works;
 *   - status data is answered from an old reading while the API is down.
 *
 *   npm run upstream:check
 */
import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const source = await readFile(fileURLToPath(new URL("../src/lib/upstream-json.ts", import.meta.url)), "utf8");
const dir = await mkdtemp(path.join(tmpdir(), "upstream-json-"));
const file = path.join(dir, "upstream-json.mjs");
await writeFile(file, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
const { fetchFirstJson } = await import(pathToFileURL(file).href);

const hits = { good: 0, hung: 0, stalled: 0 };
const servers = [];
function serve(name, handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      hits[name]++;
      handler(req, res);
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}/`));
  });
}
const goodUrl = await serve("good", (_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify([{ slug: "x" }]));
});
const hungUrl = await serve("hung", () => {
  // Accepts the request and never answers.
});
const stalledUrl = await serve("stalled", (_req, res) => {
  // Sends the headers and the start of the body, then goes quiet.
  res.writeHead(200, { "content-type": "application/json" });
  res.write('[{"slug":"x"');
});

const accept = (v) => Array.isArray(v) && v.length > 0;
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};
const timed = async (fn) => {
  const t0 = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - t0 };
};

const BUDGET = 400;
const SLACK = 600;

// 1 + 2: an upstream that does not answer, or stops mid-body, never holds a caller past the budget.
for (const [name, url] of [["answers nothing", hungUrl], ["stops in the middle of the body", stalledUrl]]) {
  const { value, ms } = await timed(() =>
    Promise.all(Array.from({ length: 20 }, () => fetchFirstJson(`t-${name}`, [url], { next: { revalidate: 60 } }, BUDGET, accept))),
  );
  check(value.every((v) => v === null) && ms < BUDGET + SLACK, `${name}: 20 concurrent callers get null within the budget (${ms} ms)`);
}

// 3: the request never goes through Next.js' fetch cache (no `next` option, `cache: "no-store"`).
{
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = (input, init) => {
    seen.push(init);
    return realFetch(input, init);
  };
  await fetchFirstJson("t-init", [`${goodUrl}?t-init`], { next: { revalidate: 60 } }, 2000, accept);
  globalThis.fetch = realFetch;
  check(seen.length === 1 && seen[0].cache === "no-store" && !("next" in seen[0]), "requests use cache: no-store and no `next` option (Next.js fetch cache stays out)");
}

// 4: one read in flight per loader, then the answer is kept for `revalidate` seconds.
{
  hits.good = 0;
  const calls = await Promise.all(Array.from({ length: 10 }, () => fetchFirstJson("t-shared", [`${goodUrl}?t-shared`], { next: { revalidate: 60 } }, 2000, accept)));
  const again = await fetchFirstJson("t-shared", [`${goodUrl}?t-shared`], { next: { revalidate: 60 } }, 2000, accept);
  check(calls.every((v) => v?.[0]?.slug === "x") && again?.[0]?.slug === "x" && hits.good === 1, `10 concurrent calls and a later one make one request (${hits.good})`);
  hits.good = 0;
  await fetchFirstJson("t-nocache", [`${goodUrl}?t-nocache`], { cache: "no-store" }, 2000, accept);
  await fetchFirstJson("t-nocache", [`${goodUrl}?t-nocache`], { cache: "no-store" }, 2000, accept);
  check(hits.good === 2, `a loader without \`revalidate\` is read every time (${hits.good} requests for 2 calls)`);
}

// 5: when the upstream goes away, the last answer is kept for most loaders and never for status data.
{
  let up = true;
  const flaky = await serve("good", (_req, res) => {
    res.writeHead(up ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify([{ slug: "x" }]));
  });
  const read = (name, staleOnErrorMs) => fetchFirstJson(name, [`${flaky}?${name}`], { next: { revalidate: 0.05 } }, 2000, accept, { staleOnErrorMs });
  await read("t-stale");
  await read("t-status", 0);
  up = false;
  await new Promise((r) => setTimeout(r, 80));
  check((await read("t-stale"))?.[0]?.slug === "x", "the last good answer is kept while the upstream is down");
  check((await read("t-status", 0)) === null, "status data is never answered from an old reading");
}

// 6: just past its lifetime the kept answer is shown at once and the next one is read behind it; not later, and not for status.
{
  let n = 0;
  const slow = await serve("good", (_req, res) => {
    const slug = `v${++n}`;
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ slug }]));
    }, n === 1 ? 0 : 300);
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = (name, staleOnErrorMs) => timed(() => fetchFirstJson(name, [`${slow}?${name}`], { next: { revalidate: 0.5 } }, 2000, accept, { staleOnErrorMs }));
  await read("t-swr");
  await wait(600);
  const kept = await read("t-swr");
  check(kept.value?.[0]?.slug === "v1" && kept.ms < 150, `a refresh does not hold the visitor (${kept.ms} ms)`);
  await wait(400);
  const fresh = await read("t-swr");
  check(fresh.value?.[0]?.slug === "v2" && n === 2, `the next visit has the new answer (${fresh.value?.[0]?.slug}, ${n} requests)`);
  await wait(1100);
  const late = await read("t-swr");
  check(late.value?.[0]?.slug === "v3", `an answer older than twice its lifetime is not shown (${late.value?.[0]?.slug})`);
  n = 0;
  await read("t-swr-status", 0);
  await wait(600);
  const status = await read("t-swr-status", 0);
  check(status.value?.[0]?.slug === "v2", "status data waits for the current answer");
}

// 7: `next build` asks nobody.
{
  process.env.NEXT_PHASE = "phase-production-build";
  hits.good = 0;
  const value = await fetchFirstJson("t-build", [`${goodUrl}?t-build`], { next: { revalidate: 60 } }, 2000, accept);
  delete process.env.NEXT_PHASE;
  check(value === null && hits.good === 0, "during `next build` no request is made and the answer is null");
}

for (const server of servers) server.closeAllConnections?.();
for (const server of servers) server.close();
await rm(dir, { recursive: true, force: true });

if (failures.length > 0) {
  console.error(`\nupstream:check failed (${failures.length}).`);
  process.exit(1);
}
console.log("\nupstream:check passed.");
process.exit(0);
