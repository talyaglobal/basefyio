import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  /** Required when the account has a password; checked against Keycloak. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  currentPassword?: string;

  /** The authenticator code, required when the account has two-factor authentication. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/, { message: 'totp must be the 6 to 8 digit code from your authenticator' })
  totp?: string;

  @IsNotEmpty()
  @IsString()
  @MinLength(8)
  @Matches(/[A-Z]/, { message: 'Password must include at least one uppercase letter' })
  @Matches(/[a-z]/, { message: 'Password must include at least one lowercase letter' })
  @Matches(/[0-9]/, { message: 'Password must include at least one number' })
  @Matches(/[!-/:-@[-`{-~]/, {
    message: 'Password must include at least one punctuation character',
  })
  newPassword: string;

  @IsOptional()
  @IsBoolean()
  allowIdentityEdit?: boolean;
}
