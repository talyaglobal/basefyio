import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

/** A selection of migration files from the connected repository's folder (#330). */
export class RepoMigrationsSelectionDto {
  /** Folder in the repository; defaults to supabase/migrations. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  path?: string;

  /** File names from that folder's listing; they always run in name order. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  files!: string[];
}
