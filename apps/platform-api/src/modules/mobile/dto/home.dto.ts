import { ApiProperty } from '@nestjs/swagger';

export class MobileProjectCountsDto {
  @ApiProperty({ type: 'integer' })
  total!: number;

  @ApiProperty({ type: 'integer' })
  active!: number;

  @ApiProperty({ type: 'integer', description: 'Asleep: keeps its data and stops answering until someone wakes it.' })
  sleeping!: number;

  @ApiProperty({ type: 'integer', description: 'Not part of GET /projects.' })
  deactivated!: number;

  @ApiProperty({ type: 'integer' })
  settingUp!: number;

  @ApiProperty({ type: 'integer', description: 'The setup failed.' })
  failed!: number;
}

export class MobileUnreadDto {
  @ApiProperty({ type: 'integer' })
  total!: number;

  @ApiProperty({ type: 'integer' })
  critical!: number;

  @ApiProperty({ type: 'integer' })
  warning!: number;

  @ApiProperty({ type: 'integer' })
  info!: number;
}

export class MobileUsageItemDto {
  @ApiProperty({
    description: 'projects, members, storage, database, api_requests, bandwidth or mau. Skip an unknown one.',
    example: 'storage',
  })
  metric!: string;

  @ApiProperty({ description: 'count or bytes.', example: 'bytes' })
  unit!: string;

  @ApiProperty({ type: 'integer', format: 'int64' })
  used!: number;

  @ApiProperty({ type: 'integer', format: 'int64', nullable: true, description: 'null: the plan has no limit.' })
  limit!: number | null;
}

export class MobilePlanUsageDto {
  @ApiProperty({ type: String, nullable: true, example: 'Pro' })
  planName!: string | null;

  @ApiProperty({ type: [MobileUsageItemDto] })
  items!: MobileUsageItemDto[];
}

export class MobileOpenIncidentDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ description: 'NONE, MINOR, MAJOR or CRITICAL.', example: 'MINOR' })
  impact!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startedAt!: string;
}

export class MobilePlatformStatusDto {
  @ApiProperty({ description: 'operational, degraded, down or unknown. Treat any other value as unknown.', example: 'operational' })
  overall!: string;

  @ApiProperty({ type: [MobileOpenIncidentDto] })
  openIncidents!: MobileOpenIncidentDto[];
}

export class MobileHomeDto {
  @ApiProperty()
  teamId!: string;

  @ApiProperty({ type: MobileProjectCountsDto })
  projects!: MobileProjectCountsDto;

  @ApiProperty({ type: MobileUnreadDto })
  unreadNotifications!: MobileUnreadDto;

  /** Absent, not null: a nullable reference would become an `allOf` wrapper in the contract. */
  @ApiProperty({ type: MobilePlanUsageDto, required: false })
  usage?: MobilePlanUsageDto;

  /** Absent when the status could not be read. */
  @ApiProperty({ type: MobilePlatformStatusDto, required: false })
  platform?: MobilePlatformStatusDto;
}
