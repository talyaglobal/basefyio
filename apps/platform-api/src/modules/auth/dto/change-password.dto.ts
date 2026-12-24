import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { minLengthContext, PASSWORD_MIN_LENGTH, passwordRule } from '../../../common/errors/auth-errors';

export class ChangePasswordDto {
  /** Required when the account has a password; checked against Keycloak. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  currentPassword?: string;

  /** The authenticator code, required when the account has two-factor authentication. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/, { message: 'totp must be the 6 to 8 digit code from your authenticator', context: { code: 'AUTHENTICATOR_CODE_FORMAT' } })
  totp?: string;

  @IsNotEmpty()
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { context: minLengthContext })
  @Matches(/[A-Z]/, passwordRule('uppercase'))
  @Matches(/[a-z]/, passwordRule('lowercase'))
  @Matches(/[0-9]/, passwordRule('number'))
  @Matches(/[!-/:-@[-`{-~]/, passwordRule('punctuation'))
  newPassword: string;

  @IsOptional()
  @IsBoolean()
  allowIdentityEdit?: boolean;
}
