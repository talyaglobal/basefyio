import { sniffMime } from '../storage-facade/content-sniff';

/**
 * The CV is untrusted: its type is decided from its bytes. The client's `mimetype` and file
 * name are never believed on their own; the name only tells a DOCX apart from any other zip.
 */

export const PDF_MIME = 'application/pdf';
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface CvType {
  mime: typeof PDF_MIME | typeof DOCX_MIME;
  ext: 'pdf' | 'docx';
}

export function detectCvType(buffer: Buffer, originalName: string | undefined): CvType | null {
  if (!buffer || buffer.length === 0) return null;
  const sniffed = sniffMime(buffer.subarray(0, 16));
  if (sniffed === 'application/pdf') return { mime: PDF_MIME, ext: 'pdf' };
  if (sniffed === 'application/zip' && /\.docx$/i.test((originalName ?? '').trim())) {
    // A Word document is a zip whose entry names (stored uncompressed) include the content-types
    // part and the word/ folder; any other zip renamed to .docx is refused.
    if (buffer.includes('[Content_Types].xml', 0, 'latin1') && buffer.includes('word/', 0, 'latin1')) {
      return { mime: DOCX_MIME, ext: 'docx' };
    }
  }
  return null;
}

// Control characters, C1 controls, bidi overrides and isolates (a name that reads "cv.pdf" but is not).
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const UNSAFE = /["\\/:*?<>|;=%`$]/g;

/**
 * The applicant's file name, kept only as metadata: no path, no control or bidi characters,
 * no quotes or separators, at most 200 characters, and always ending in the extension the
 * bytes say (so "cv.pdf.exe" becomes "cv.pdf.exe.pdf", never an executable name).
 */
export function sanitiseCvFileName(original: string | undefined, ext: CvType['ext']): string {
  let name = String(original ?? '');
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.normalize('NFC').replace(INVISIBLE, '').replace(UNSAFE, '_').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s_-]+/, '');
  const suffix = `.${ext}`;
  if (name.toLowerCase().endsWith(suffix)) name = name.slice(0, -suffix.length);
  name = name.replace(/[.\s]+$/, '');
  const base = Array.from(name).slice(0, 200 - suffix.length).join('') || 'cv';
  return `${base}${suffix}`;
}

/** RFC 5987 value: percent-encode everything outside attr-char. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * `Content-Disposition` for the download: always an attachment, an ASCII fallback with
 * nothing that can end the quoted string or the header, and the UTF-8 name encoded.
 */
export function cvContentDisposition(fileName: string): string {
  const clean = String(fileName ?? '').replace(INVISIBLE, '').replace(UNSAFE, '_');
  const ascii = clean.replace(/[^A-Za-z0-9._ ()-]/g, '_').slice(0, 200) || 'cv';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(clean || 'cv')}`;
}
