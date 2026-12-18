import { IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_SERVICE_ACCOUNT_BYTES } from './service-account';

/** The connection check: the key file's text, the team the migration is for, and how many documents to sample. */
export class ValidateFirestoreDto {
  /** The service-account key file as text. Read once, never stored. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SERVICE_ACCOUNT_BYTES)
  serviceAccount: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;

  /** Documents sampled per collection for the proposal (default 20, at most 50; 16 MB of samples in all). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  sampleSize?: number;
}

/** Start: the key file again (it is not kept between the two calls), the approved proposal, and the target. */
export class StartFirestoreDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SERVICE_ACCOUNT_BYTES)
  serviceAccount: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;

  /** Name of the new project (ignored for a re-run into an existing one). */
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name: string;

  /** Re-run into this project instead of creating one. Must belong to teamId. */
  @IsOptional()
  @IsUUID('4')
  existingProjectId?: string;

  /** The proposal the user approved; checked field by field in the service (approved-proposal.ts). */
  @IsObject()
  proposal: Record<string, unknown>;
}
