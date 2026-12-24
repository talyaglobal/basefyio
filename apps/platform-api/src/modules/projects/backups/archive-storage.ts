import { extname } from 'path';

/** Next to `buckets.json` in an archive's storage folder: what the files themselves cannot carry. */
export const FILE_DETAILS = 'files.json';

export interface StoredFileDetails {
  bucket: string;
  name: string;
  contentType?: string;
  cacheControl?: string;
  /** The file's own metadata, as the object store keeps it (JSON text). */
  metadata?: string;
}

const text = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !/[\r\n\0]/.test(v) ? v : undefined;

export function fileDetails(bucket: string, name: string, meta: Record<string, unknown> | undefined): StoredFileDetails {
  return {
    bucket,
    name,
    contentType: text(meta?.['content-type'], 255),
    cacheControl: text(meta?.['cache-control'], 255),
    metadata: text(meta?.['user-metadata'], 8192),
  };
}

/** Types by extension, for archives made before `files.json` existed. */
const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.heic': 'image/heic',
  '.pdf': 'application/pdf', '.json': 'application/json', '.zip': 'application/zip', '.csv': 'text/csv',
  '.txt': 'text/plain', '.md': 'text/markdown', '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.xml': 'application/xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export interface RestoredFile {
  contentType: string;
  headers: Record<string, string>;
  userMetadata?: Record<string, unknown>;
}

/** How to write a restored file. `raw` is the parsed `files.json` of an archive: untrusted, any part may be missing. */
export function restoredFiles(raw: unknown): (bucket: string, name: string) => RestoredFile {
  const known = new Map<string, StoredFileDetails>();
  for (const d of Array.isArray(raw) ? raw : []) {
    if (d && typeof d.bucket === 'string' && typeof d.name === 'string') known.set(`${d.bucket}/${d.name}`, d);
  }
  return (bucket, name) => {
    const d = known.get(`${bucket}/${name}`);
    const cacheControl = text(d?.cacheControl, 255);
    const headers: Record<string, string> = {};
    if (cacheControl) headers['Cache-Control'] = cacheControl;
    let userMetadata: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(text(d?.metadata, 8192) ?? 'null');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) userMetadata = parsed;
    } catch {
      // Unreadable metadata costs the metadata, not the file.
    }
    return {
      contentType: text(d?.contentType, 255) ?? TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream',
      headers,
      userMetadata,
    };
  };
}
