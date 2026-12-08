import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';

/** POST /sql/cancel — stop a run the dashboard started with this runId (#41). */
export class CancelSqlDto {
  @IsUUID()
  projectId!: string;

  @IsUUID()
  runId!: string;
}

/** Saved queries: at most 200 characters of name, 100 000 of SQL. */
export const SAVED_QUERY_NAME_MAX = 200;
export const SAVED_QUERY_SQL_MAX = 100_000;

export class CreateSavedQueryDto {
  @IsUUID()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SAVED_QUERY_NAME_MAX)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SAVED_QUERY_SQL_MAX)
  query!: string;
}

export class UpdateSavedQueryDto {
  @IsUUID()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SAVED_QUERY_NAME_MAX)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SAVED_QUERY_SQL_MAX)
  query!: string;
}
