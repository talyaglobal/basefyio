import { clipLogMessage } from './function-invocations.service';

describe('clipLogMessage (feedback #616)', () => {
  it('keeps a line within the cap whole', () => {
    expect(clipLogMessage('x'.repeat(10_000))).toHaveLength(10_000);
  });

  it('keeps a line the runtime already marked, marker included', () => {
    const marked = 'a'.repeat(10_000) + '… [truncated 10000 chars]';
    expect(clipLogMessage(marked)).toBe(marked);
  });

  it('cuts an unmarked 20 KB line at 10000 characters and says how many were cut', () => {
    const out = clipLogMessage('z'.repeat(20_000));
    expect(out.startsWith('z'.repeat(10_000) + '…')).toBe(true);
    expect(out.endsWith('[truncated 10000 chars]')).toBe(true);
  });
});
