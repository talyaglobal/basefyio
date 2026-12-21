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
import { MAX_API_KEY_LENGTH, MAX_APPWRITE_ID_LENGTH, MAX_CA_CERTIFICATE_BYTES, MAX_URL_LENGTH } from './appwrite-credentials';

/**
 * How to reach the source: the Appwrite endpoint (https), the project ID, an API key with read scopes, and optionally
 * one database ID. Read once per request, never stored; the start seals them in the job and the job clears them when
 * it ends.
 */
export class AppwriteConnectionDto {
  /** For example https://cloud.appwrite.io/v1 or https://appwrite.example.com/v1. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_URL_LENGTH)
  endpoint: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_APPWRITE_ID_LENGTH)
  projectId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_API_KEY_LENGTH)
  apiKey: string;

  /** One database; absent copies every database of the project. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_APPWRITE_ID_LENGTH)
  databaseId?: string;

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

export class ValidateAppwriteDto extends AppwriteConnectionDto {}

export class StartAppwriteDto extends AppwriteConnectionDto {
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
