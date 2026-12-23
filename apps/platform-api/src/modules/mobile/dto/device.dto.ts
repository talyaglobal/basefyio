import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { MOBILE_PLATFORMS, MobilePlatform } from '../mobile-client';

/** Language tags and time zones as devices report them. Loose on purpose: an unusual one must not stop a sign-in. */
export const DEVICE_TAG_RE = /^[A-Za-z0-9_+\-/@=;.]{1,64}$/;

export const PUSH_ENVIRONMENTS = ['sandbox', 'production'] as const;
export type PushEnvironment = (typeof PUSH_ENVIRONMENTS)[number];

export class MobileDeviceDto {
  @ApiProperty({ description: 'Equals the `deviceId` of the sign-in on that device.' })
  id!: string;

  @ApiProperty({ enum: MOBILE_PLATFORMS })
  platform!: MobilePlatform;

  @ApiProperty({ example: 'Pixel 10' })
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  model!: string | null;

  @ApiProperty({ type: String, nullable: true })
  osVersion!: string | null;

  @ApiProperty({ example: '1.0.0' })
  appVersion!: string;

  @ApiProperty({ description: 'Whether a push token is registered.' })
  pushEnabled!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  lastSeenAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export class MobileDeviceListDto {
  @ApiProperty({ type: [MobileDeviceDto] })
  devices!: MobileDeviceDto[];
}

export class RegisterPushTokenDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'APNs token (hex) or FCM registration token. null removes it, for example when the user turned notifications off.',
  })
  @ValidateIf((o: RegisterPushTokenDto) => o.pushToken !== null)
  @IsString()
  @MaxLength(4096)
  @Matches(/^[\x21-\x7e]+$/, { message: 'pushToken is not valid' })
  pushToken!: string | null;

  @ApiPropertyOptional({ enum: PUSH_ENVIRONMENTS, description: 'APNs environment of the token. iOS only.' })
  @IsOptional()
  @IsIn(PUSH_ENVIRONMENTS)
  pushEnvironment?: PushEnvironment;

  @ApiPropertyOptional({ description: 'Language tag of the device, when it may have changed.', example: 'tr-TR' })
  @IsOptional()
  @Matches(DEVICE_TAG_RE)
  locale?: string;

  @ApiPropertyOptional({ description: 'IANA time zone of the device, when it may have changed.', example: 'Europe/Istanbul' })
  @IsOptional()
  @Matches(DEVICE_TAG_RE)
  timezone?: string;
}

export class MobileDeviceRevokedDto {
  @ApiProperty({
    description:
      'True when the session of the device itself ended. False when it shared the dashboard session, which goes on until the user signs out there.',
  })
  sessionEnded!: boolean;
}
