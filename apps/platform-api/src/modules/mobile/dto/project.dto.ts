import { ApiProperty } from '@nestjs/swagger';

export class MobileProjectDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty()
  teamId!: string;

  @ApiProperty({
    description:
      'ACTIVE, PAUSED (asleep), DEACTIVATED, PROVISIONING (being set up) or FAILED (the setup failed). Show an unknown value as it is.',
    example: 'ACTIVE',
  })
  status!: string;

  @ApiProperty({ description: 'RELATIONAL or NOSQL.', example: 'RELATIONAL' })
  databaseType!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Set for a preview branch: the project it belongs to.' })
  parentProjectId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  branchName!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class MobileProjectListDto {
  @ApiProperty({ type: [MobileProjectDto] })
  projects!: MobileProjectDto[];
}

export class MobileSetupStepDto {
  @ApiProperty()
  key!: string;

  @ApiProperty({ description: 'English name of the step.' })
  label!: string;

  @ApiProperty({ example: 'pending' })
  state!: string;
}

export class MobileProjectSetupDto {
  @ApiProperty({ type: String, nullable: true, description: 'Why the setup failed.' })
  error!: string | null;

  @ApiProperty({ type: [MobileSetupStepDto] })
  steps!: MobileSetupStepDto[];
}

export class MobileProjectDetailDto extends MobileProjectDto {
  @ApiProperty({ example: 'eu-central' })
  region!: string;

  @ApiProperty({ description: 'Whether the user may deactivate or delete the project. The server checks again.' })
  canManage!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastImportAt!: string | null;

  /** Only while the project is being set up, or after that failed. */
  @ApiProperty({ type: MobileProjectSetupDto, required: false })
  setup?: MobileProjectSetupDto;
}
