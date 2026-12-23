import { normaliseUrl } from '../../common/utils/http-url';
import { cvContentDisposition, detectCvType, DOCX_MIME, PDF_MIME, sanitiseCvFileName } from './careers-cv';
import {
  newReference,
  normaliseGithub,
  normaliseLinkedin,
  normaliseWebsite,
  slugify,
  validateApplication,
} from './careers-fields';

const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj');
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml....word/document.xml')]);
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....payload.exe')]);

describe('CV type comes from the bytes', () => {
  it('a PDF is a PDF whatever its name', () => {
    expect(detectCvType(PDF, 'cv.docx')).toEqual({ mime: PDF_MIME, ext: 'pdf' });
    expect(detectCvType(PDF, undefined)).toEqual({ mime: PDF_MIME, ext: 'pdf' });
  });

  it('a zip is a DOCX only with a .docx name and Word parts inside', () => {
    expect(detectCvType(DOCX, 'Ana CV.DOCX')).toEqual({ mime: DOCX_MIME, ext: 'docx' });
    expect(detectCvType(DOCX, 'cv.zip')).toBeNull();
    expect(detectCvType(ZIP, 'cv.docx')).toBeNull();
  });

  it('anything else is refused, including a renamed file and an empty one', () => {
    expect(detectCvType(Buffer.from('<html><script>alert(1)</script>'), 'cv.pdf')).toBeNull();
    expect(detectCvType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'cv.pdf')).toBeNull();
    expect(detectCvType(Buffer.alloc(0), 'cv.pdf')).toBeNull();
  });
});

describe('CV file name', () => {
  it('drops paths, control and bidi characters, and forces the sniffed extension', () => {
    expect(sanitiseCvFileName('../../etc/passwd', 'pdf')).toBe('passwd.pdf');
    expect(sanitiseCvFileName('C:\\Users\\a\\My CV.pdf', 'pdf')).toBe('My CV.pdf');
    expect(sanitiseCvFileName('cv\u202Efdp.exe', 'pdf')).toBe('cvfdp.exe.pdf');
    expect(sanitiseCvFileName('a"b;c\r\nd.pdf', 'pdf')).toBe('a_b_cd.pdf');
    expect(sanitiseCvFileName('', 'docx')).toBe('cv.docx');
    expect(sanitiseCvFileName('...', 'pdf')).toBe('cv.pdf');
    expect(sanitiseCvFileName('x'.repeat(500), 'pdf')).toHaveLength(200);
  });

  it('the download header cannot be broken out of', () => {
    const h = cvContentDisposition('evil"\r\nSet-Cookie: x=1;.pdf');
    expect(h.startsWith('attachment; filename="')).toBe(true);
    expect(h).not.toMatch(/[\r\n]/);
    expect(h.split('"').length).toBe(3);
    expect(cvContentDisposition('Gül Şahin CV.pdf')).toBe(
      `attachment; filename="G_l _ahin CV.pdf"; filename*=UTF-8''G%C3%BCl%20%C5%9Eahin%20CV.pdf`,
    );
  });
});

describe('links are http(s) and normalised', () => {
  it('GitHub: a handle after the fixed prefix or a github.com URL', () => {
    expect(normaliseGithub('ana-dev')).toBe('https://github.com/ana-dev');
    expect(normaliseGithub('github.com/ana-dev')).toBe('https://github.com/ana-dev');
    expect(normaliseGithub('https://github.com/ana-dev/tool.js')).toBe('https://github.com/ana-dev/tool.js');
    expect(normaliseGithub('https://evil.test/ana')).toBe('invalid');
    expect(normaliseGithub('javascript:alert(1)')).toBe('invalid');
    expect(normaliseGithub('')).toBeNull();
  });

  it('LinkedIn: a profile name or a linkedin.com URL', () => {
    expect(normaliseLinkedin('ana-dev')).toBe('https://www.linkedin.com/in/ana-dev');
    expect(normaliseLinkedin('https://tr.linkedin.com/in/ana')).toBe('https://tr.linkedin.com/in/ana');
    expect(normaliseLinkedin('https://linkedin.com.evil.test/in/x')).toBe('invalid');
  });

  it('websites get a scheme, never credentials or other protocols', () => {
    expect(normaliseWebsite('ana.dev/work')).toBe('https://ana.dev/work');
    expect(normaliseWebsite('http://ana.dev')).toBe('http://ana.dev/');
    expect(normaliseWebsite('ftp://ana.dev')).toBe('invalid');
    expect(normaliseUrl('https://user:pw@ana.dev')).toBeNull();
    expect(normaliseUrl('https://localhost')).toBeNull();
    expect(normaliseUrl('data:text/html,<b>')).toBeNull();
  });
});

describe('validateApplication', () => {
  const good = {
    fullName: '  Ana   Yılmaz ',
    email: ' Ana@Example.COM ',
    location: 'Izmir, Türkiye',
    proudOf: 'x'.repeat(120),
    consentNotice: 'true',
  };

  it('normalises a complete answer', () => {
    const { value, errors } = validateApplication(good, { openApplication: false, hasCv: true });
    expect(errors).toEqual({});
    expect(value).toMatchObject({ fullName: 'Ana Yılmaz', email: 'ana@example.com', phone: null, talentPoolConsent: false });
  });

  it('answers every problem at once, field by field', () => {
    const { errors } = validateApplication(
      { email: 'nope', proudOf: 'short', githubUrl: 'https://evil.test', phone: 'call me', talentPoolConsent: 'true' },
      { openApplication: true, hasCv: false },
    );
    expect(Object.keys(errors).sort()).toEqual(
      ['consentNotice', 'cv', 'email', 'fullName', 'githubUrl', 'interest', 'location', 'phone', 'proudOf'].sort(),
    );
  });

  it('enforces the 100–2000 characters of "something you built"', () => {
    expect(validateApplication({ ...good, proudOf: 'x'.repeat(99) }, { openApplication: false, hasCv: true }).errors.proudOf).toBeDefined();
    expect(validateApplication({ ...good, proudOf: 'x'.repeat(2001) }, { openApplication: false, hasCv: true }).errors.proudOf).toBeDefined();
  });

  it('strips control characters from one-line fields (no header or log injection)', () => {
    const { value } = validateApplication({ ...good, fullName: 'Ana\r\nBcc: x@y.z' }, { openApplication: false, hasCv: true });
    expect(value.fullName).toBe('Ana Bcc: x@y.z');
  });
});

describe('references and slugs', () => {
  it('references are BF- and 6 Crockford characters, random', () => {
    const refs = new Set(Array.from({ length: 200 }, () => newReference()));
    for (const r of refs) expect(r).toMatch(/^BF-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(refs.size).toBeGreaterThan(195);
  });

  it('slugs are lower-case ASCII with single hyphens', () => {
    expect(slugify('Senior Backend Engineer (Platform)')).toBe('senior-backend-engineer-platform');
    expect(slugify('Geliştirici Avukatı')).toBe('gelistirici-avukati');
    expect(slugify('!!!')).toBe('role');
  });
});
