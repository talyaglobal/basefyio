import { IsBoolean, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_CA_CERTIFICATE_BYTES, MAX_CONNECTION_STRING_LENGTH } from './couchbase-credentials';

/**
 * How to reach the source: a `couchbases://` connection string or a host (and port), the bucket, the login and the
 * certificate choices. Read once per request, never stored; the start seals them in the job and the job clears them
 * when it ends.
 */
export class CouchbaseConnectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONNECTION_STRING_LENGTH)
  connectionString?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  /** The Query service's HTTPS port (default 18093). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  /** The bucket to copy. Empty on validate: the answer lists the buckets this login can see (one is then picked). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bucket?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  username: string;

  @IsString()
  @MaxLength(1024)
  password: string;

  /** The user's explicit "trust this certificate" (a self-signed cluster): encrypted, not verified. */
  @IsOptional()
  @IsBoolean()
  trustCertificate?: boolean;

  /** The cluster's CA as PEM (Capella and self-managed clusters sign with their own), added to the trust anchors. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CA_CERTIFICATE_BYTES)
  caCertificate?: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;
}

export class ValidateCouchbaseDto extends CouchbaseConnectionDto {
  /** Documents sampled per collection for the proposal (default 100, at most 1000; 64 MB of samples in all). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  sampleSize?: number;
}

export class StartCouchbaseDto extends CouchbaseConnectionDto {
  /** Name of the new project. */
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name: string;

  /** The proposal the user approved; checked field by field in the service. */
  @IsObject()
  proposal: Record<string, unknown>;
}
