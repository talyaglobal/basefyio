import { ApiProperty } from '@nestjs/swagger';

// No description beside a `type: SomeDto`: it turns the reference into an `allOf`, which the Swift and Kotlin
// generators answer with a wrapper type. Describe the fields of the DTO instead.

export class MobileMinimumVersionsDto {
  @ApiProperty({ example: '1.0.0', description: 'Oldest supported version of the iOS app.' })
  ios!: string;

  @ApiProperty({ example: '1.0.0', description: 'Oldest supported version of the Android app.' })
  android!: string;
}

export class MobileUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: String, nullable: true, description: 'First and last name, or null when neither is set.' })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Interface language the user chose, or null for the device language.', example: 'tr' })
  locale!: string | null;

  @ApiProperty({ description: 'Platform operator. Shows the operator section; the server checks the role again on every request.' })
  isRoot!: boolean;
}

export class MobileTeamDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ description: 'OWNER, ADMIN or MEMBER. Treat an unknown value as MEMBER.', example: 'OWNER' })
  role!: string;
}

export class MobileBootstrapDto {
  @ApiProperty({ type: MobileMinimumVersionsDto })
  minimumVersions!: MobileMinimumVersionsDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'boolean' },
    description: 'Feature flags for this user. A missing name means off; ignore unknown names.',
  })
  features!: Record<string, boolean>;

  @ApiProperty({ type: MobileUserDto })
  user!: MobileUserDto;

  @ApiProperty({ type: [MobileTeamDto] })
  teams!: MobileTeamDto[];
}
