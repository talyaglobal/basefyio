import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
import { copyText } from '../copy-text';

describe('copyText', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('announces a copy only after it happened', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyText('abc', 'ID copied')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('abc');
    expect(toast.success).toHaveBeenCalledWith('ID copied');
  });

  it('stays quiet about success when the caller shows its own mark', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await expect(copyText('abc')).resolves.toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } }],
    ['missing', {}],
  ])('says so when the clipboard is %s', async (_name, nav) => {
    vi.stubGlobal('navigator', nav);
    await expect(copyText('abc', 'ID copied')).resolves.toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
