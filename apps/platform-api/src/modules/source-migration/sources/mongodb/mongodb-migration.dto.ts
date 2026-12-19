import { IsBoolean, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_MONGO_CA_CERTIFICATE_BYTES, MAX_MONGO_CONNECTION_STRING_LENGTH } from './mongodb-credentials';

/**
 * How to reach the source: the connection string, the database to copy and the certificate choices. Read once per
 * request, never stored; the start seals them in the job and the job clears them when it ends.
 */
export class MongoConnectionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MONGO_CONNECTION_STRING_LENGTH)
  connectionString: string;

  /** The database to copy; default: the database in the connection string's path. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  database?: string;

  /** The user's explicit "trust this certificate" (a self-signed server): encrypted, not verified. */
  @IsOptional()
  @IsBoolean()
  trustCertificate?: boolean;

  /** The server's CA as PEM, added to the system's trust anchors. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MONGO_CA_CERTIFICATE_BYTES)
  caCertificate?: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;
}

export class ValidateMongoDto extends MongoConnectionDto {
  /** Documents sampled per collection for the proposal (default 20, at most 50; 16 MB of samples in all). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  sampleSize?: number;
}

export class StartMongoDto extends MongoConnectionDto {
  /** Name of the new project. */
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name: string;

  /** The proposal the user approved; checked field by field in the service. */
  @IsObject()
  proposal: Record<string, unknown>;
}
