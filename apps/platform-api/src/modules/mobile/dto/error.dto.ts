import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class MobileErrorDto {
  @ApiProperty({ type: 'integer', example: 426 })
  statusCode!: number;

  @ApiProperty({ description: 'Stable machine code; localise by this.', example: 'upgrade_required' })
  code!: string;

  @ApiProperty({ description: 'English explanation, for logs and as a fallback.' })
  message!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Structured detail of some codes: `upgrade_required` has `minimumVersion` and `platform`; a 429 or 503 may have `retryAfterSeconds`.',
  })
  details?: Record<string, unknown>;

  @ApiProperty({ type: String, format: 'date-time' })
  timestamp!: string;
}
