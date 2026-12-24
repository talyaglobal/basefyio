import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { APP_VERSION_RE, MOBILE_PLATFORMS, MobilePlatform } from '../mobile-client';
import { DEVICE_TAG_RE } from './device.dto';
import { displayText } from './display-text';

const STATE_RE = /^[a-f0-9]{32}$/;

export class StartMobileLoginDto {
  @ApiProperty({
    description: '32 random bytes in lower-case hex. Kept on the device; the code is useless without it.',
    pattern: '^[a-f0-9]{64}$',
  })
  @IsString()
  @MaxLength(64)
  nonce!: string;

  @ApiProperty({ enum: MOBILE_PLATFORMS })
  @IsIn(MOBILE_PLATFORMS)
  platform!: MobilePlatform;

  @ApiProperty({ description: 'Shown on the page that asks the user. Cut to 64 characters.', example: 'Pixel 10' })
  @Transform(({ value }) => displayText(value))
  @IsString()
  @IsNotEmpty()
  deviceName!: string;

  @ApiProperty({ pattern: APP_VERSION_RE.source, example: '1.0.0' })
  @Matches(APP_VERSION_RE, { message: 'appVersion must be x.y.z' })
  appVersion!: string;
}

export class MobileLoginStartedDto {
  @ApiProperty({ description: 'Id of this sign-in request. Valid for 15 minutes.' })
  state!: string;

  @ApiProperty({ description: 'Open this page in the system browser sheet. It ends at https://<dashboard>/mobile-callback with `code` or `error`: access_denied, account_locked, too_many_attempts, wrong_account, no_sign_in_method or session_not_created. Treat an unknown one as session_not_created.' })
  authorizeUrl!: string;
}

export class MobileDeviceDetailsDto {
  @ApiPropertyOptional({ description: '`deviceId` of an earlier sign-in on this device, so it is not listed twice. An unknown one is ignored.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiPropertyOptional({ example: 'iPhone18,1' })
  @IsOptional()
  @Transform(({ value }) => displayText(value))
  @IsString()
  model?: string;

  @ApiPropertyOptional({ example: '26.2' })
  @IsOptional()
  @Transform(({ value }) => displayText(value))
  @IsString()
  osVersion?: string;

  @ApiPropertyOptional({ description: 'Language tag of the device.', example: 'tr-TR' })
  @IsOptional()
  @Matches(DEVICE_TAG_RE)
  locale?: string;

  @ApiPropertyOptional({ description: 'IANA time zone of the device.', example: 'Europe/Istanbul' })
  @IsOptional()
  @Matches(DEVICE_TAG_RE)
  timezone?: string;
}

export class ExchangeMobileCodeDto {
  @ApiProperty({ description: '`code` of the callback URL. Works once, for 2 minutes.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  code!: string;

  @ApiProperty({ description: 'The nonce this sign-in was started with.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  nonce!: string;

  @ApiPropertyOptional({ type: MobileDeviceDetailsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => MobileDeviceDetailsDto)
  device?: MobileDeviceDetailsDto;
}

export class MobileSessionDto {
  @ApiProperty({ description: 'This device under /api/mobile/v1/devices. Keep it, also after signing out.' })
  deviceId!: string;

  @ApiProperty()
  accessToken!: string;

  @ApiProperty({ description: 'Keep it in the Keychain or behind the Keystore, and replace it with the one every refresh returns.' })
  refreshToken!: string;

  @ApiProperty({ type: 'integer', description: 'Seconds the access token lives.' })
  expiresIn!: number;

  @ApiProperty({ example: 'Bearer' })
  tokenType!: string;
}

/** Dashboard only: names a pending request. */
export class MobileLoginStateDto {
  @Matches(STATE_RE, { message: 'state is not valid' })
  state!: string;
}

/** Dashboard only: the step after Allow. */
export class ConfirmMobileLoginDto {
  @Matches(STATE_RE, { message: 'id is not valid' })
  id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password!: string;

  /** The authenticator code, for accounts that have one. */
  @IsOptional()
  @Matches(/^\d{6,8}$/, { message: 'totp must be the digits of the code' })
  totp?: string;

  /** The human check, when the step before asked for one: a Turnstile token, or without Turnstile the answer to the question. */
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  turnstileToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  captchaAnswer?: string;
}
