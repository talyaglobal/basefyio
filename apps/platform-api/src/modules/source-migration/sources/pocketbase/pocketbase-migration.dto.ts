import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { MAX_SELECTED_TABLES } from '../../../projects/migration-table-selection.util';
import { MAX_CA_CERTIFICATE_BYTES, MAX_TOKEN_LENGTH, MAX_URL_LENGTH } from './pocketbase-credentials';

/**
 * How to reach the source: the server's https address and a superuser login (email and password) or a superuser
 * token. Read once per request, never stored; the start seals them in the job and the job clears them when it ends.
 */
export class PocketbaseConnectionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_URL_LENGTH)
  url: string;

  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;

  /** A superuser token instead of the email and password. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TOKEN_LENGTH)
  token?: string;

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

export class ValidatePocketbaseDto extends PocketbaseConnectionDto {}

export class StartPocketbaseDto extends PocketbaseConnectionDto {
  /** Name of the new project. */
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name: string;

  /** Picked collections as "public.name"; absent means every collection. */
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
