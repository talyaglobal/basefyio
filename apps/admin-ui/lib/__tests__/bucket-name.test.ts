import { describe, expect, it } from 'vitest';
import { newBucketName } from '../bucket-name';

describe('newBucketName', () => {
  it('keeps underscores, dots and spaces', () => {
    expect(newBucketName('user_files')).toBe('user_files');
    expect(newBucketName('assets.v2')).toBe('assets.v2');
    expect(newBucketName('customer docs')).toBe('customer docs');
  });

  it('lower-cases, replaces what the API refuses and trims the ends', () => {
    expect(newBucketName('  Photos/2026! ')).toBe('photos-2026');
    expect(newBucketName('_tmp_')).toBe('tmp');
    expect(newBucketName('***')).toBe('');
  });

  it('never ends on a separator after the cut at 63 characters', () => {
    expect(newBucketName(`${'a'.repeat(62)}_b`)).toBe('a'.repeat(62));
  });
});
