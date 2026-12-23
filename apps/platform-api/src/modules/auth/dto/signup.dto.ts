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
  MinLength,
} from 'class-validator';

/** Version of the terms a sign-up accepts; bump it when the terms change. */
export const TERMS_VERSION = '2026-12-17';
/** Version of the privacy policy and data notice in force at sign-up; bump it when they change. */
export const PRIVACY_VERSION = '2026-12-17';

export class SignupDto {
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long' })
  @Matches(/[A-Z]/, { message: 'Password must include at least one uppercase letter' })
  @Matches(/[a-z]/, { message: 'Password must include at least one lowercase letter' })
  @Matches(/[0-9]/, { message: 'Password must include at least one number' })
  @Matches(/[!-/:-@[-`{-~]/, {
    message: 'Password must include at least one punctuation character',
  })
  password!: string;

  @IsString()
  @IsOptional()
  firstName?: string;

  @IsString()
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

  @Equals(true, { message: 'You must accept the Terms of Use, the Privacy Policy and the Data Notice' })
  acceptedTerms!: true;
}
