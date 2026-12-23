import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_SELECTED_TABLES } from '../../../projects/migration-table-selection.util';
import { MAX_CA_CERTIFICATE_BYTES, MAX_CONNECTION_STRING_LENGTH } from './mssql-credentials';

/**
 * How to reach the source: a connection string (`mssql://`, `sqlserver://`, JDBC or `Server=...;Database=...`), or the
 * separate fields. Read once per request, never stored; the start seals them in the job and the job clears them when
 * it ends.
 */
export class MssqlConnectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONNECTION_STRING_LENGTH)
  connectionString?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  database?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  user?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;

  /** The user's explicit "trust this certificate" (a self-signed server): encrypted, not verified. */
  @IsOptional()
  @IsBoolean()
  trustCertificate?: boolean;

  /** The server's CA as PEM, added to the system's trust anchors. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CA_CERTIFICATE_BYTES)
  caCertificate?: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;
}

export class ValidateMssqlDto extends MssqlConnectionDto {}

export class StartMssqlDto extends MssqlConnectionDto {
  /** Name of the new project. */
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name: string;

  /** Picked tables as "public.name" (the name they land under); absent means every table. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SELECTED_TABLES)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  tables?: string[];

  /** Copy the non-unique indexes (default true). */
  @IsOptional()
  @IsBoolean()
  includeIndexes?: boolean;

  /** Copy the foreign keys (default true). */
  @IsOptional()
  @IsBoolean()
  includeForeignKeys?: boolean;
}
