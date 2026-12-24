// Lets Node (22.15 or newer) import the site's TypeScript the way the bundler does: "@/…", a relative path without
// an extension, and JSON without an import attribute. For scripts and tests only: import this file first.
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const SRC = new URL("../src/", import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), SRC) : specifier.startsWith(".") && context.parentURL?.startsWith(SRC.href) ? new URL(specifier, context.parentURL) : null;
    if (local) for (const end of ["", ".ts"]) if (/\.\w+$/.test(local.pathname + end) && existsSync(fileURLToPath(local.href + end))) return next(local.href + end, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".json") && context.importAttributes?.type !== "json" && url.startsWith(SRC.href)) {
      return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")}`, shortCircuit: true };
    }
    return next(url, context);
  },
});
