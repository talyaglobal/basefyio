import { Readable } from 'stream';
import { peekStream, sniffMime } from './content-sniff';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

describe('sniffMime', () => {
  it('recognises common binary formats and leaves text alone', () => {
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMime(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffMime(Buffer.from('hello world'))).toBeNull();
    expect(sniffMime(Buffer.alloc(0))).toBeNull();
  });
});

describe('peekStream', () => {
  it('returns the first bytes and the new stream still yields everything', async () => {
    const { head, body } = await peekStream(Readable.from([PNG, Buffer.from('tail')]), 8);
    expect(head.equals(PNG.subarray(0, 8))).toBe(true);
    const all: Buffer[] = [];
    for await (const c of body) all.push(Buffer.from(c));
    expect(Buffer.concat(all).equals(Buffer.concat([PNG, Buffer.from('tail')]))).toBe(true);
  });
  it('copes with a stream shorter than asked', async () => {
    const { head, body } = await peekStream(Readable.from([Buffer.from('ab')]), 8);
    expect(head.toString()).toBe('ab');
    const all: Buffer[] = [];
    for await (const c of body) all.push(Buffer.from(c));
    expect(Buffer.concat(all).toString()).toBe('ab');
  });
});
