import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { APP_VERSION_RE, MOBILE_PLATFORMS, MobilePlatform } from '../mobile-client';

const STATE_RE = /^[a-f0-9]{32}$/;

/**
 * A device name as it can be shown: the asking app chooses it, so control, invisible and text-direction characters
 * go (they could make the consent page read differently), and it is cut to a length that fits the page.
 */
export function displayText(value: unknown, max = 64): unknown {
  if (typeof value !== 'string') return value;
  return Array.from(value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, max)
    .join('')
    .trim();
}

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

  @ApiProperty({ description: 'Open this page in the system browser sheet. It ends at https://<dashboard>/mobile-callback with `code` or `error`.' })
  authorizeUrl!: string;
}

export class ExchangeMobileCodeDto {
  @ApiProperty({ description: '`code` of the callback URL. Works once, for 5 minutes.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  code!: string;

  @ApiProperty({ description: 'The nonce this sign-in was started with.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  nonce!: string;
}

export class MobileSessionDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty({ description: 'Keep it in the Keychain or behind the Keystore. Every refresh returns a new one.' })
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

/** Dashboard only: "Allow". */
export class AuthorizeMobileLoginDto extends MobileLoginStateDto {
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}
