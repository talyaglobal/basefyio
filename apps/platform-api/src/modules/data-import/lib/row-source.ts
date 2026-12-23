/**
 * Where an import file is read from. Reads are ranges, not one long stream: a slow table
 * would otherwise keep a storage connection open and idle for as long as the import takes.
 */
export interface RowSource {
  size: number;
  /** The bytes from `offset`, `length` of them (fewer only at the end of the file). */
  read(offset: number, length: number): Promise<Buffer>;
}

export function bufferSource(buffer: Buffer): RowSource {
  return { size: buffer.length, read: async (offset, length) => buffer.subarray(offset, offset + length) };
}

/** Bytes fetched at a time while a file is read piece by piece. */
export const READ_PIECE_BYTES = 1024 * 1024;
/** The first piece is never smaller: the CSV delimiter and line ends are read off it. */
export const FIRST_PIECE_BYTES = 64 * 1024;

/** The file in pieces of exactly `pieceBytes` (the last one shorter), however short the storage answers. */
export async function* pieces(source: RowSource, from = 0, pieceBytes = READ_PIECE_BYTES): AsyncGenerator<Buffer> {
  for (let at = from; at < source.size; ) {
    const wanted = Math.min(at === from ? Math.max(pieceBytes, FIRST_PIECE_BYTES) : pieceBytes, source.size - at);
    const parts: Buffer[] = [];
    for (let got = 0; got < wanted; ) {
      const part = await source.read(at + got, wanted - got);
      if (part.length === 0) throw new Error('The import file ended earlier than expected.');
      parts.push(part);
      got += part.length;
    }
    at += wanted;
    yield parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }
}

/** The whole file in memory of its own, so it can be handed to another thread without a copy. */
export async function readAll(source: RowSource): Promise<Uint8Array<ArrayBuffer>> {
  const all = new Uint8Array(new ArrayBuffer(source.size));
  let at = 0;
  for await (const piece of pieces(source)) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
}
