import { describe, expect, it } from 'vitest';
import { bytesToSize, describeLimits, isMimePattern, limitViolation, parseMimeList, sizeLimitError, sizeToBytes } from '../storage-limits';

describe('bucket limit form', () => {
  it('turns a size and unit into bytes; empty means no limit', () => {
    expect(sizeToBytes('5', 'MB')).toBe(5 * 1024 * 1024);
    expect(sizeToBytes('1.5', 'GB')).toBe(1.5 * 1024 ** 3);
    expect(sizeToBytes(' ', 'KB')).toBeNull();
    expect(() => sizeToBytes('-1', 'MB')).toThrow(/positive/);
    expect(() => sizeToBytes('abc', 'MB')).toThrow(/positive/);
    expect(() => sizeToBytes('0', 'MB')).toThrow(/at least 1 byte/);
  });

  it('accepts decimal MB with a point or a comma and reports bad input inline (#357)', () => {
    expect(sizeToBytes('0.01', 'MB')).toBe(Math.round(0.01 * 1024 * 1024));
    expect(sizeToBytes('0,01', 'MB')).toBe(Math.round(0.01 * 1024 * 1024));
    expect(sizeToBytes('.5', 'KB')).toBe(512);
    expect(sizeLimitError('0.01', 'MB')).toBeNull();
    expect(sizeLimitError('', 'MB')).toBeNull();
    expect(sizeLimitError('1MB', 'MB')?.message).toMatch(/positive number/);
    expect(sizeLimitError('0.0000001', 'KB')?.message).toMatch(/at least 1 byte/);
  });

  it('shows a stored limit in the largest unit that fits', () => {
    expect(bytesToSize(5 * 1024 * 1024)).toEqual({ value: '5', unit: 'MB' });
    expect(bytesToSize(2 * 1024 ** 3)).toEqual({ value: '2', unit: 'GB' });
    expect(bytesToSize(1536)).toEqual({ value: '1.5', unit: 'KB' });
    expect(bytesToSize(null)).toEqual({ value: '', unit: 'MB' });
  });

  it('reads a typed MIME list separated by commas, spaces or lines', () => {
    expect(parseMimeList('image/png, image/jpeg\nIMAGE/png  application/pdf')).toEqual([
      'image/png',
      'image/jpeg',
      'application/pdf',
    ]);
    expect(parseMimeList('  ')).toBeNull();
    expect(isMimePattern('image/*')).toBe(true);
    expect(isMimePattern('*/*')).toBe(true);
    expect(isMimePattern('png')).toBe(false);
    expect(isMimePattern('*/png')).toBe(false);
  });

  it('says why a bucket will refuse a file before it is sent', () => {
    const limits = { fileSizeLimit: 1024, allowedMimeTypes: ['image/*'] };
    expect(limitViolation('avatars', limits, { size: 2048, type: 'image/png' })?.message).toMatch(/accepts files up to 1 KB/);
    expect(limitViolation('avatars', limits, { size: 10, type: 'application/pdf' })?.message).toMatch(/application\/pdf are not allowed/);
    expect(limitViolation('avatars', limits, { size: 10, type: '' })?.message).toMatch(/application\/octet-stream/);
    expect(limitViolation('avatars', limits, { size: 10, type: 'image/webp' })).toBeNull();
    expect(limitViolation('open', {}, { size: 10 ** 9, type: 'x/y' })).toBeNull();
  });

  it('summarises the limits for the bucket row', () => {
    expect(describeLimits({ fileSizeLimit: 5 * 1024 * 1024, allowedMimeTypes: ['image/*'] })).toBe('≤ 5 MB · image/*');
    expect(describeLimits({ allowedMimeTypes: ['a/b', 'c/d', 'e/f'] })).toBe('a/b, c/d +1');
    expect(describeLimits({ fileSizeLimit: null, allowedMimeTypes: null })).toBeNull();
  });
});
