/**
 * The dashboard sends uploads through app.basefyio.com, whose ingress refuses a request body over
 * 10 MB (413). Files from this size up go through a resumable session, in chunks below that limit
 * (#261). The server keeps a chunk between 5 and 64 MiB.
 */
export const RESUMABLE_THRESHOLD = 8 * 1024 * 1024;
/** A data import from this size up goes straight to object storage with a presigned address, past the same limit. */
export const PROXY_UPLOAD_LIMIT = RESUMABLE_THRESHOLD;
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
