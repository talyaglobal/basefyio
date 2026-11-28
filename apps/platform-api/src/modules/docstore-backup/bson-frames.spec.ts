import { BSON } from 'mongodb';
import { BsonFrameCounter, BsonFrameError, countBsonDocuments } from './bson-frames';

const docs = [{ a: 1 }, { b: 'two', nested: { c: [1, 2, 3] } }, {}];
const body = Buffer.concat(docs.map((d) => Buffer.from(BSON.serialize(d))));

describe('BSON framing', () => {
  it('counts concatenated documents', () => {
    expect(countBsonDocuments(body)).toBe(3);
    expect(countBsonDocuments(Buffer.alloc(0))).toBe(0);
  });

  it('counts the same when the input arrives one byte at a time', () => {
    const counter = new BsonFrameCounter();
    for (let i = 0; i < body.length; i++) counter.push(body.subarray(i, i + 1));
    expect(counter.end()).toBe(3);
  });

  it('fails on cut-off input, inside the header or inside a document', () => {
    expect(() => countBsonDocuments(body.subarray(0, body.length - 1))).toThrow(BsonFrameError);
    expect(() => countBsonDocuments(Buffer.concat([body, Buffer.from([0x10, 0x00])]))).toThrow(/truncated/);
  });

  it('fails on an impossible length prefix', () => {
    const bad = Buffer.from(body);
    bad.writeInt32LE(2, 0);
    expect(() => countBsonDocuments(bad)).toThrow(/invalid length 2/);
    const huge = Buffer.from(body);
    huge.writeInt32LE(0x7fffffff, 0);
    expect(() => countBsonDocuments(huge)).toThrow(/invalid length/);
  });

  it('fails when a document does not end with its terminator', () => {
    const bad = Buffer.from(body);
    const first = bad.readInt32LE(0);
    bad[first - 1] = 0x01;
    expect(() => countBsonDocuments(bad)).toThrow(/missing terminator/);
  });
});
