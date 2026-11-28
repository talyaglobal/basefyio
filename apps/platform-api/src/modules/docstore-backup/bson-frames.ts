/**
 * Walks a stream of concatenated BSON documents (the body of a mongodump
 * `.bson` file) by their length prefixes, without decoding them.
 *
 * Each document starts with its total length as a little-endian int32 and ends
 * with a 0x00 byte. The counter keeps at most four header bytes between chunks,
 * so a file of any size is checked in constant memory.
 */

/** Largest document the server accepts (16 MiB) plus its internal headroom. */
export const MAX_BSON_DOCUMENT_BYTES = 16 * 1024 * 1024 + 16 * 1024;

export class BsonFrameError extends Error {}

export class BsonFrameCounter {
  private documentsSeen = 0;
  private readonly header = Buffer.alloc(4);
  private headerFill = 0;
  /** Bytes of the current document still to come after its header; 0 between documents. */
  private remaining = 0;
  private offset = 0;

  get documents(): number {
    return this.documentsSeen;
  }

  push(chunk: Buffer): void {
    let i = 0;
    while (i < chunk.length) {
      if (this.remaining === 0) {
        const take = Math.min(4 - this.headerFill, chunk.length - i);
        chunk.copy(this.header, this.headerFill, i, i + take);
        this.headerFill += take;
        i += take;
        if (this.headerFill < 4) break;
        const length = this.header.readInt32LE(0);
        if (length < 5 || length > MAX_BSON_DOCUMENT_BYTES) {
          throw new BsonFrameError(
            `document ${this.documentsSeen + 1} at byte ${this.offset}: invalid length ${length}`,
          );
        }
        this.remaining = length - 4;
        this.headerFill = 0;
      }
      const take = Math.min(this.remaining, chunk.length - i);
      i += take;
      this.remaining -= take;
      if (this.remaining === 0) {
        if (chunk[i - 1] !== 0x00) {
          throw new BsonFrameError(`document ${this.documentsSeen + 1} at byte ${this.offset}: missing terminator`);
        }
        this.documentsSeen += 1;
        this.offset += this.header.readInt32LE(0);
      }
    }
  }

  /** The document count; throws when the input stopped inside a document. */
  end(): number {
    if (this.headerFill !== 0 || this.remaining !== 0) {
      throw new BsonFrameError(`truncated input: document ${this.documentsSeen + 1} at byte ${this.offset} is incomplete`);
    }
    return this.documentsSeen;
  }
}

/** Count the documents of a whole buffer; throws on truncated or corrupt framing. */
export function countBsonDocuments(buffer: Buffer): number {
  const counter = new BsonFrameCounter();
  counter.push(buffer);
  return counter.end();
}
