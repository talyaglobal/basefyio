// The built artefact of a function version: what the build returns, the control plane stores (bundleKey,
// bundleSha256, bundleSize) and the router pushes to a sandbox at load.
//
// Two forms, told apart by their first bytes:
//   - v1: the ESM bundle itself (JavaScript text). Every version built before static files existed.
//   - v2: a gzip-compressed ustar archive holding `index.js` (the bundle) and the function's static files
//         (.json, .txt, .wasm, images ...) at their paths relative to the function's root. JavaScript text never
//         starts with the gzip magic bytes, so the forms cannot be confused.
// The sha256 the control plane records covers the whole artefact, so a v2 archive is checked before it is read.
// At load the supervisor writes the bundle and the files into the function's code directory, read-only (0400):
// the function may read them, never write them, and never import from outside that directory.
import { gunzip, gzip, readTar, safePath, type TarFile, writeTar } from "./tar.ts";

export const BUNDLE_NAME = "index.js";
/** Static files one artefact may carry. */
export const MAX_ASSET_FILES = 1000;

export interface Artefact {
  bundle: Uint8Array;
  assets: TarFile[];
}

export function isArchive(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Why an asset path is refused, or null. */
export function refusedAssetPath(path: string): string | null {
  let p: string | null;
  try {
    p = safePath(path);
  } catch {
    return "an unsafe path";
  }
  if (!p || p !== path) return "an unsafe path";
  if (p.length > 255) return "a path longer than 255 characters";
  if (p === BUNDLE_NAME) return "the bundle's own name";
  if (p.split("/").some((s) => s.startsWith("_bf_") || s.startsWith("."))) return "a reserved or hidden name";
  return null;
}

/** v1 when there are no static files (unchanged bytes), v2 otherwise. */
export async function packArtefact(bundle: Uint8Array<ArrayBuffer>, assets: TarFile[]): Promise<Uint8Array<ArrayBuffer>> {
  if (!assets.length) return bundle;
  if (assets.length > MAX_ASSET_FILES) throw new Error(`More than ${MAX_ASSET_FILES} static files.`);
  for (const a of assets) {
    const why = refusedAssetPath(a.path);
    if (why) throw new Error(`The static file ${JSON.stringify(a.path)} has ${why}.`);
  }
  return await gzip(writeTar([{ path: BUNDLE_NAME, data: bundle }, ...assets]));
}

/**
 * Read an artefact the router pushed. `maxUnpacked` bounds the inflated size (a v2 archive is never trusted to be
 * small). Throws a message on anything that is not exactly one bundle plus safe, unique asset paths.
 */
export async function unpackArtefact(bytes: Uint8Array<ArrayBuffer>, maxUnpacked: number): Promise<Artefact> {
  if (!isArchive(bytes)) return { bundle: bytes, assets: [] };
  const tar = await gunzip(bytes, maxUnpacked + (MAX_ASSET_FILES + 8) * 1024 * 2);
  const files = readTar(tar, MAX_ASSET_FILES + 1);
  let bundle: Uint8Array | null = null;
  const assets: TarFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    if (seen.has(f.path)) throw new Error(`The artefact holds ${JSON.stringify(f.path)} twice.`);
    seen.add(f.path);
    total += f.data.length;
    if (total > maxUnpacked) throw new Error("The artefact unpacks past the limit.");
    if (f.path === BUNDLE_NAME) {
      bundle = f.data;
      continue;
    }
    const why = refusedAssetPath(f.path);
    if (why) throw new Error(`The artefact holds a file with ${why}.`);
    assets.push(f);
  }
  if (!bundle) throw new Error("The artefact holds no bundle.");
  // A file at a path and a directory of the same name cannot both be written.
  for (const p of seen) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join("/"))) throw new Error("The artefact holds a file and a folder of the same name.");
  }
  return { bundle, assets };
}
