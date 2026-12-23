import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { LOCALE_CODES } from '@basefyio/i18n';
import { UpdateProfileDto } from './update-profile.dto';

const errors = (body: object) => validateSync(plainToInstance(UpdateProfileDto, body));

describe('UpdateProfileDto', () => {
  it('rejects a blank first name', () => {
    expect(errors({ firstName: '' })).toHaveLength(1);
    expect(errors({ firstName: '   ' })).toHaveLength(1);
  });
  it('accepts a name, and a body without one', () => {
    expect(errors({ firstName: 'Ada' })).toHaveLength(0);
    expect(errors({ lastName: '' })).toHaveLength(0);
  });

  describe('locale', () => {
    // The options of the global pipe (main.ts).
    const strict = (body: object) =>
      validateSync(plainToInstance(UpdateProfileDto, body), { whitelist: true, forbidNonWhitelisted: true });

    it('accepts every language of the registry, and null for automatic detection', () => {
      for (const locale of [...LOCALE_CODES, null]) expect(strict({ locale })).toHaveLength(0);
      expect(LOCALE_CODES).toContain('pt-BR');
    });
    it('rejects anything else: other spellings, unknown codes, the pseudo-locale, wrong types', () => {
      for (const locale of ['pt', 'PT-BR', 'zh', 'xx', 'en-XA', '', 5, ['tr'], { code: 'tr' }]) {
        expect(strict({ locale })).toHaveLength(1);
      }
    });
  });
});
