// The bundle worker: runs as its own `deno run` process with read and write limited to the build directory and the
// build cache and network limited to the package registries (build.ts sets the flags). `Deno.bundle` resolves and
// loads modules under those permissions, so an import of another project's files or of /proc is refused.
// The external source map lists every input the bundle holds; build.ts checks it (Deno.bundle reads some files,
// e.g. extensionless ones, without a permission check). Prints one JSON line: { ok, errors: string[] }.
const [entry, out] = Deno.args;
// deno-lint-ignore no-explicit-any
const bundle = (Deno as any).bundle;
const res = await bundle({ entrypoints: [entry], outputDir: out, platform: "deno", write: true, minify: false, sourcemap: "external" }).catch(
  (err: Error) => ({ success: false, errors: [{ text: err?.message ?? String(err) }] }),
);
// deno-lint-ignore no-explicit-any
const errors = ((res?.errors ?? []) as any[]).map((e) => String(e?.text ?? e)).slice(0, 20);
console.log(JSON.stringify({ ok: !!res?.success && errors.length === 0, errors }));
