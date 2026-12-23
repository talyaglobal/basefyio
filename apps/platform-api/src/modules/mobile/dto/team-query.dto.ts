import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

// Only a string is an id: `?teamId[not]=x` arrives as an object, which Prisma reads as an operator.

export class TeamQueryDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  teamId!: string;
}

export class OptionalTeamQueryDto {
  @ApiPropertyOptional({ description: 'Leave it out for the projects of every team of the user.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  teamId?: string;
}
