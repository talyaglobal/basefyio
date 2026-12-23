import { LOCALE_CODES } from '@basefyio/i18n';
import {
  Equals,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PASSWORD_MIN_LENGTH, passwordRule, termsRule } from '../../../common/errors/auth-errors';

/** Version of the terms a sign-up accepts; bump it when the terms change. */
export const TERMS_VERSION = '2026-12-17';
/** Version of the privacy policy and data notice in force at sign-up; bump it when they change. */
export const PRIVACY_VERSION = '2026-12-17';

export class SignupDto {
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, passwordRule('min_length'))
  @Matches(/[A-Z]/, passwordRule('uppercase'))
  @Matches(/[a-z]/, passwordRule('lowercase'))
  @Matches(/[0-9]/, passwordRule('number'))
  @Matches(/[!-/:-@[-`{-~]/, passwordRule('punctuation'))
  password!: string;

  @IsString()
  @MaxLength(100)
  @IsOptional()
  firstName?: string;

  @IsString()
  @MaxLength(100)
  @IsOptional()
  lastName?: string;

  @IsString()
  @IsOptional()
  planName?: string;

  @IsString()
  @IsOptional()
  turnstileToken?: string;

  /** The optional, separate marketing box. Absent or false means no marketing consent. */
  @IsBoolean()
  @IsOptional()
  marketingConsent?: boolean;

  /** The language of the sign-up page: the mails are written in it and the account starts with it. */
  @IsOptional()
  @IsIn(LOCALE_CODES as string[])
  locale?: string | null;

  @Equals(true, termsRule)
  acceptedTerms!: true;
}
