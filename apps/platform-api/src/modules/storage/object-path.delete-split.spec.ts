import { deletableInBatch, splitForDelete } from './object-path';

describe('deletableInBatch (#629)', () => {
  it.each(['a.png', 'dir/ü ñ 日本.txt', 'emoji-😀.png', 'old\\name.txt', 'a&b<c>.txt'])('%s goes in a batch', (k) => {
    expect(deletableInBatch(k)).toBe(true);
  });

  it.each(['a\u0001b.png', 'tab\tname', 'line\nbreak', 'cr\rname', 'del\u007f', 'lone\ud800', 'lone\udc00x', 'nonchar￿'])(
    '%j is deleted on its own',
    (k) => expect(deletableInBatch(k)).toBe(false),
  );

  it('splits keeping order', () => {
    expect(splitForDelete(['a', 'b\u0001', 'c', 'd\u0002'])).toEqual({ batch: ['a', 'c'], single: ['b\u0001', 'd\u0002'] });
  });
});
