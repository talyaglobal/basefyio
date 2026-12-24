import { LOCALE_CODES } from '@basefyio/i18n';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/\S/,{ message: 'First name is required', context: { code: 'FIRST_NAME_REQUIRED' } })
  firstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  githubUsername?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @IsOptional()
  @IsBoolean()
  notifySignIn?: boolean;

  @IsOptional()
  @IsBoolean()
  notifySignInNewDevice?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyTeamInvite?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyBrowserPush?: boolean;

  @IsOptional()
  @IsBoolean()
  allowIdentityEdit?: boolean;

  /** Interface language, an exact code of packages/i18n. null goes back to automatic detection. */
  @IsOptional()
  @IsIn(LOCALE_CODES as string[])
  locale?: string | null;
}
