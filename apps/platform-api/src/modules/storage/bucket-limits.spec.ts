import {
  BucketLimitInputError,
  applyLimitsPatch,
  bareMimeType,
  checkUpload,
  contentViolation,
  formatBytes,
  isMimePattern,
  mimeAllowed,
  parseAllowedMimeTypes,
  parseBucketBody,
  parseFileSizeLimit,
} from './bucket-limits';

describe('parseFileSizeLimit', () => {
  it.each([
    [1048576, 1048576],
    ['1048576', 1048576],
    ['10MB', 10 * 1024 * 1024],
    ['10 mb', 10 * 1024 * 1024],
    ['1.5 GB', 1.5 * 1024 ** 3],
    ['500KiB', 500 * 1024],
    ['2tb', 2 * 1024 ** 4],
    ['12b', 12],
  ])('reads %p as %p bytes', (raw, bytes) => {
    expect(parseFileSizeLimit(raw)).toBe(bytes);
  });

  it('treats null and an empty string as "no limit"', () => {
    expect(parseFileSizeLimit(null)).toBeNull();
    expect(parseFileSizeLimit('')).toBeNull();
  });

  it.each([[0], [-1], [1.5], ['abc'], ['10 parsecs'], ['-5MB'], [true], [{}], [[]], [Number.NaN], ['6TB']])(
    'refuses %p',
    (raw) => {
      expect(() => parseFileSizeLimit(raw)).toThrow(BucketLimitInputError);
    },
  );

  it('names the field in the message', () => {
    expect(() => parseFileSizeLimit('x', 'file_size_limit')).toThrow(/file_size_limit/);
  });
});

describe('parseAllowedMimeTypes', () => {
  it('trims, lowercases and de-duplicates', () => {
    expect(parseAllowedMimeTypes([' Image/PNG ', 'image/png', 'image/*', 'application/vnd.ms-excel'])).toEqual([
      'image/png',
      'image/*',
      'application/vnd.ms-excel',
    ]);
  });

  it('treats null and an empty list as "any type"', () => {
    expect(parseAllowedMimeTypes(null)).toBeNull();
    expect(parseAllowedMimeTypes([])).toBeNull();
    expect(parseAllowedMimeTypes(['  '])).toBeNull();
  });

  it.each([['image'], ['*/png'], ['image/png; charset=x'], ['a b/c']])('refuses the pattern %p', (p) => {
    expect(() => parseAllowedMimeTypes([p])).toThrow(/not a media type/);
  });

  it.each([['image/png'], [[1]], [{ a: 1 }]])('refuses a non-list %p', (raw) => {
    expect(() => parseAllowedMimeTypes(raw)).toThrow(BucketLimitInputError);
  });

  it('caps the list length', () => {
    const many = Array.from({ length: 101 }, (_, i) => `application/x-t${i}`);
    expect(() => parseAllowedMimeTypes(many)).toThrow(/at most 100/);
  });

  it('accepts the wildcards', () => {
    expect(isMimePattern('*/*')).toBe(true);
    expect(isMimePattern('video/*')).toBe(true);
    expect(isMimePattern('image/svg+xml')).toBe(true);
  });
});

describe('mimeAllowed', () => {
  it('allows everything without a list', () => {
    expect(mimeAllowed('anything/at-all', null)).toBe(true);
    expect(mimeAllowed('anything/at-all', [])).toBe(true);
  });

  it('matches exact types, type wildcards and */*', () => {
    expect(mimeAllowed('image/png', ['image/png'])).toBe(true);
    expect(mimeAllowed('image/webp', ['image/*'])).toBe(true);
    expect(mimeAllowed('text/plain', ['*/*'])).toBe(true);
    expect(mimeAllowed('video/mp4', ['image/*', 'application/pdf'])).toBe(false);
  });

  it('ignores parameters and case', () => {
    expect(mimeAllowed('Text/Plain; charset=utf-8', ['text/plain'])).toBe(true);
  });

  it('a type wildcard does not match a different top-level type with the same prefix', () => {
    expect(mimeAllowed('imagex/png', ['image/*'])).toBe(false);
  });

  it('reads a missing content type as application/octet-stream', () => {
    expect(bareMimeType(undefined)).toBe('application/octet-stream');
    expect(mimeAllowed('', ['application/octet-stream'])).toBe(true);
    expect(mimeAllowed(undefined, ['image/*'])).toBe(false);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 bytes'],
    [512, '512 bytes'],
    [1024, '1 KB'],
    [5 * 1024 * 1024, '5 MB'],
    [1.5 * 1024 ** 3, '1.5 GB'],
  ])('%p -> %p', (n, s) => expect(formatBytes(n)).toBe(s));
});

describe('checkUpload', () => {
  const limits = { fileSizeLimit: 5 * 1024 * 1024, allowedMimeTypes: ['image/*'] };

  it('passes what fits', () => {
    expect(checkUpload('avatars', limits, { size: 1024, contentType: 'image/png' })).toBeNull();
    expect(checkUpload('avatars', null, { size: 10 ** 12, contentType: 'x/y' })).toBeNull();
  });

  it('answers 413 naming the bucket and its limit', () => {
    const v = checkUpload('avatars', limits, { size: 6 * 1024 * 1024, contentType: 'image/png' });
    expect(v?.status).toBe(413);
    expect(v?.message).toMatch(/bucket "avatars" accepts files up to 5 MB \(5242880 bytes\)/);
    expect(v?.message).toMatch(/6 MB/);
  });

  it('a file exactly at the limit is accepted', () => {
    expect(checkUpload('avatars', limits, { size: 5 * 1024 * 1024, contentType: 'image/png' })).toBeNull();
  });

  it('answers 415 naming the type and the accepted list', () => {
    const v = checkUpload('avatars', limits, { size: 10, contentType: 'application/pdf' });
    expect(v?.status).toBe(415);
    expect(v?.message).toBe('Files of type application/pdf are not allowed in bucket "avatars"; it accepts: image/*');
  });

  it('leaves the size check to the stream when the length is unknown', () => {
    expect(checkUpload('avatars', limits, { contentType: 'image/png' })).toBeNull();
  });
});

describe('parseBucketBody', () => {
  it('refuses unknown fields with their names (they used to be swallowed with a 200)', () => {
    expect(() => parseBucketBody({ public: true, colour: 'red', size: 1 }, ['public'])).toThrow(
      /Unknown fields: colour, size/,
    );
  });

  it('reads camelCase and snake_case spellings', () => {
    expect(parseBucketBody({ fileSizeLimit: '1MB', allowedMimeTypes: ['image/*'] }, []).limits).toEqual({
      fileSizeLimit: 1024 * 1024,
      allowedMimeTypes: ['image/*'],
    });
    expect(parseBucketBody({ file_size_limit: 10, allowed_mime_types: null }, []).limits).toEqual({
      fileSizeLimit: 10,
      allowedMimeTypes: null,
    });
  });

  it('refuses both spellings of one field', () => {
    expect(() => parseBucketBody({ fileSizeLimit: 1, file_size_limit: 2 }, [])).toThrow(/not both/);
  });

  it('keeps absent fields absent so they are not changed', () => {
    expect(parseBucketBody({ public: true }, ['public'])).toEqual({ fields: { public: true }, limits: {} });
    expect(parseBucketBody(undefined, ['public'])).toEqual({ fields: {}, limits: {} });
  });

  it('refuses a body that is not an object', () => {
    expect(() => parseBucketBody([1], [])).toThrow(/JSON object/);
    expect(() => parseBucketBody('x', [])).toThrow(/JSON object/);
  });
});

describe('applyLimitsPatch', () => {
  it('changes only the fields the patch names', () => {
    const current = { fileSizeLimit: 10, allowedMimeTypes: ['image/*'] };
    expect(applyLimitsPatch(current, { fileSizeLimit: 20 })).toEqual({ fileSizeLimit: 20, allowedMimeTypes: ['image/*'] });
    expect(applyLimitsPatch(current, { allowedMimeTypes: null })).toEqual({ fileSizeLimit: 10, allowedMimeTypes: null });
    expect(applyLimitsPatch(null, {})).toEqual({ fileSizeLimit: null, allowedMimeTypes: null });
  });
});

describe('contentViolation (#424, #8)', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const textOnly = { fileSizeLimit: null, allowedMimeTypes: ['text/plain'] };

  it('refuses known bytes the list does not allow, whatever the declared type', () => {
    const v = contentViolation('notes', textOnly, PNG, 'text/plain; charset=utf-8');
    expect(v).toMatchObject({ status: 415, sniffed: 'image/png' });
    expect(v?.message).toBe('The file\'s content is image/png (declared as text/plain); bucket "notes" accepts: text/plain');
  });

  it('passes allowed bytes, unknown bytes, and buckets with no type list', () => {
    expect(contentViolation('img', { fileSizeLimit: null, allowedMimeTypes: ['image/*'] }, PNG, 'image/png')).toBeNull();
    expect(contentViolation('notes', textOnly, Buffer.from('hello world'), 'text/plain')).toBeNull();
    expect(contentViolation('notes', { fileSizeLimit: 10, allowedMimeTypes: null }, PNG, 'text/plain')).toBeNull();
    expect(contentViolation('notes', null, PNG, 'text/plain')).toBeNull();
  });
});

describe('contentViolation: declared binary type with other content (#612)', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const pngOnly = { fileSizeLimit: null, allowedMimeTypes: ['image/png'] };
  const html = Buffer.from('<html><body><script>alert(1)</script></body></html>');

  afterEach(() => {
    delete process.env.STORAGE_SNIFF_STRICT;
  });

  it('refuses HTML sent as image/png', () => {
    expect(contentViolation('qa2-lim', pngOnly, html, 'image/png')).toMatchObject({ status: 415, sniffed: 'text/html' });
  });

  it('refuses markup after a BOM and white space, and SVG/XML, declared as a signature type', () => {
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('  \n<!doctype html>')]);
    expect(contentViolation('b', pngOnly, bom, 'image/png')).toMatchObject({ status: 415 });
    expect(contentViolation('b', pngOnly, Buffer.from('<?xml version="1.0"?><svg/>'), 'image/png; x=y')).toMatchObject({ status: 415 });
  });

  it('keeps accepting a real PNG, and a bucket with no type list', () => {
    expect(contentViolation('b', pngOnly, PNG, 'image/png')).toBeNull();
    expect(contentViolation('b', { fileSizeLimit: null, allowedMimeTypes: null }, html, 'image/png')).toBeNull();
  });

  it('leaves other disagreement alone unless STORAGE_SNIFF_STRICT=1', () => {
    const both = { fileSizeLimit: null, allowedMimeTypes: ['image/png', 'image/jpeg'] };
    expect(contentViolation('b', both, PNG, 'image/jpeg')).toBeNull();
    expect(contentViolation('b', pngOnly, Buffer.from('plain bytes here'), 'image/png')).toBeNull();
    process.env.STORAGE_SNIFF_STRICT = '1';
    expect(contentViolation('b', both, PNG, 'image/jpeg')).toMatchObject({ status: 415, sniffed: 'image/png' });
    expect(contentViolation('b', pngOnly, Buffer.from('plain bytes here'), 'image/png')).toMatchObject({ status: 415 });
    expect(contentViolation('b', pngOnly, PNG, 'image/png')).toBeNull();
  });
});
