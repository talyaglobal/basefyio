import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  Matches,
  IsBoolean,
  IsString,
  IsNotEmpty,
  IsUrl,
  MinLength,
  IsOptional,
  IsUUID,
  IsIn,
} from 'class-validator';
import { MAX_SELECTED_TABLES, TABLE_REF_PATTERN } from '../migration-table-selection.util';

export class ImportSupabaseDto {
  @IsUrl({ require_tld: false }, { message: 'Invalid Supabase URL', context: { code: 'SOURCE_URL_INVALID' } })
  @IsNotEmpty()
  supabaseUrl: string;

  @IsString()
  @IsNotEmpty()
  serviceRoleKey: string;

  /** Optional: direct Postgres read fallback when PostgREST cannot read a table (rare if service_role is correct). */
  @IsOptional()
  @IsString()
  databasePassword?: string;

  @IsString()
  @MinLength(2)
  name: string;

  @IsString()
  @IsNotEmpty()
  teamId: string;

  /**
   * 'sync' compares this project against the source and fetches only what it
   * has gained, instead of rebuilding everything. Requires existingProjectId.
   */
  @IsOptional()
  @IsIn(['full', 'sync'])
  mode?: 'full' | 'sync';

  /** Re-import into this basefyio project instead of creating a new one. Must belong to teamId. */
  @IsOptional()
  @IsUUID('4')
  existingProjectId?: string;

  /**
   * Sync only: before comparing, add the source's primary key to tables that
   * were imported without one (where the rows here are unique on it). Off by
   * default — building the index locks each repaired table for a moment.
   */
  @IsOptional()
  @IsBoolean()
  repairKeys?: boolean;

  /**
   * The source tables to copy, as "schema.table" (only the public schema today).
   * Absent means every table, so clients that predate the pick keep working.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least one table to migrate', context: { code: 'SOURCE_TABLES_REQUIRED' } })
  @ArrayMaxSize(MAX_SELECTED_TABLES)
  @IsString({ each: true })
  @Matches(TABLE_REF_PATTERN, { each: true, message: 'Each table must be a schema.table name' })
  tables?: string[];

  /**
   * Copy the source's non-unique indexes. Absent means true. Primary keys,
   * unique constraints and unique indexes are always copied. Only the schema
   * copy (with the database password) honours it; the API-only route builds
   * primary keys alone either way.
   */
  @IsOptional()
  @IsBoolean()
  includeIndexes?: boolean;

  /** Copy the source's foreign keys (referential integrity). Absent means true; same scope as includeIndexes. */
  @IsOptional()
  @IsBoolean()
  includeForeignKeys?: boolean;
}

/** The connection check before a migration; the database password is optional and only read once. */
export class ValidateSupabaseDto {
  @IsString()
  @IsNotEmpty()
  supabaseUrl: string;

  @IsString()
  @IsNotEmpty()
  serviceRoleKey: string;

  @IsOptional()
  @IsString()
  databasePassword?: string;
}
