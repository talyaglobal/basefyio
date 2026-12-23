import {
  Equals,
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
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

  @Equals(true, { message: 'You must accept the Terms of Use, the Privacy Policy and the Data Notice' })
  acceptedTerms!: true;
}
