import { BadRequestException } from '@nestjs/common';
import { isLocale } from '@basefyio/i18n';

/**
 * The optional `locale` of a request body that no DTO class checks. Left out, null or empty: null.
 * Anything that is not a language of the registry is refused, like on the profile endpoint.
 */
export function optionalLocale(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!isLocale(value)) throw new BadRequestException({ statusCode: 400, code: 'INVALID_LOCALE', message: 'locale must be one of the supported languages' });
  return value;
}
