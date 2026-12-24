/**
 * Why a background job (an import, a migration, an export) stopped, as the queue keeps it: one English line, the
 * message of the error the worker threw. Written like SERVER_TEXTS in texts.ts. A code has its text in the
 * dashboard's serverTexts.json or, when a refused request says the same, in serverErrors.json. The fixed texts of a
 * source check (migration-error-codes.ts) are looked up as well, see `jobFailureCode`.
 */
export const JOB_FAILURES: readonly (readonly [code: string, text: string])[] = [
  // Any job
  ['JOB_IMPORT_FAILED', 'Import failed'],
  ['JOB_EXPORT_FAILED', 'Export failed'],
  ['JOB_UNKNOWN_ERROR', 'Unknown error'],
  ['JOB_CANCELLED', 'Cancelled by user'],
  ['JOB_CANCELLED', 'Import cancelled by user'],
  ['JOB_CANCELLED', 'Migration cancelled by user'],
  ['JOB_CANCELLED', 'Job cancelled'],
  ['JOB_RESTARTED', 'Stale import job recovered after server restart'],
  ['JOB_RESTARTED', 'Stale export job recovered after server restart'],
  ['JOB_TIMED_OUT', 'Import job timed out after {hours#} hours'],
  ['JOB_TIMED_OUT', 'Migration timed out after {hours#} hours'],
  ['JOB_TIMED_OUT', 'Import job stopped making progress (exceeded the {hours#}h ceiling)'],
  ['JOB_NO_PROGRESS', 'Import job stopped making progress (no progress for {minutes#} min)'],
  ['JOB_PROJECT_NOT_FOUND', 'Project not found'],
  ['JOB_PROJECT_NOT_FOUND', 'Project {id} not found'],

  // Migrations
  ['JOB_SOURCE_UNAVAILABLE', '{source} migrations are not available on this worker'],
  ['JOB_SOURCE_UNAVAILABLE', '{source} migrations are switched off on this server, so this migration did not start and nothing was copied.'],
  ['JOB_SOURCE_UNAVAILABLE', '{source} migrations are switched off on this server, so this migration did not start and nothing was copied. Start it again once the feature is available.'],
  ['JOB_LOCK_LOST', 'The migration lost its team lock (another start took it), so it stopped before copying anything. Start it again.'],
  ['JOB_LOCK_LOST', 'The migration lost its team lock (it was taken over by another start), so it stopped before copying anything. Start it again.'],
  ['JOB_NO_LONGER_ACTIVE', 'The migration was stopped because its job was no longer active (failed by the queue monitor). Start it again.'],
  ['JOB_CREDENTIALS_GONE', 'The source credentials are no longer on this job. Start the migration again.'],
  ['JOB_CREDENTIALS_REFUSED', 'Firestore could not connect with these credentials.'],
  ['JOB_TABLES_TOO_LARGE', 'The selected tables hold {sizeBytes%}; this team can migrate up to {limitBytes%}.'],
  ['JOB_COLLECTIONS_TOO_LARGE', 'The selected collections hold about {sizeBytes%}; this team can migrate up to {limitBytes%}.'],
  ['JOB_COLLECTIONS_TOO_LARGE', 'The approved collections hold about {sizeBytes%}; this team can migrate up to {limitBytes%}.'],
  ['JOB_COLLECTIONS_TOO_LARGE', 'The approved collections hold {sizeBytes%}; this team can migrate up to {limitBytes%}.'],
  ['JOB_SIZE_REACHED', 'The copy passed the size this team can migrate ({limitBytes%}) and was stopped.'],
  ['JOB_COLLECTION_READ_FAILED', 'Reading the collection {name} failed {count#} times, so the migration stopped. {reason@!}'],
  ['JOB_NOTHING_CREATED', 'None of the source schema could be created in the project, so nothing was copied.'],
  ['JOB_SCHEMA_UNREAD', 'The schema could not be read from the source, so nothing was copied. Check that the login can read the schema, then start again.'],
  ['JOB_SOURCE_VERSION', 'The source runs {version}; this server can copy from PostgreSQL {oldest} to {newest}.'],
  ['JOB_TOO_MANY_TABLES', 'The source database has more than {limit#} tables; a migration can copy up to {limit#}.'],
  ['JOB_TOO_MANY_TABLES', 'The source has more than {limit#} tables in its public schema; a migration can copy up to {limit#}.'],
  ['JOB_TOO_MANY_COLLECTIONS', 'The bucket has more than {limit#} collections; a migration can copy up to {limit#}.'],
  ['JOB_TOO_MANY_COLLECTIONS', 'The project has more than {limit#} collections; a migration can copy up to {limit#}.'],
  ['JOB_TOO_MANY_COLLECTIONS', 'This database has more than {limit#} collections. A migration reads at most {limit#}; move the collections to migrate into a database of their own, or ask us.'],

  // Data import
  ['JOB_IMPORT_INTERRUPTED', 'The import was interrupted by a platform update before it finished, and it was not started again so that no row is written twice. Compare the table with the file, then import the missing rows.'],
  ['JOB_TABLE_REMOVED', '{reason@} The new table was removed, so you can fix the problem and import again with the same name.'],
  ['JOB_TABLE_NOT_FOUND', 'Target table "{schema}"."{table}" not found'],
  ['JOB_TABLE_NOT_FOUND', 'Table "{table}" not found'],
  ['JOB_TABLE_AMBIGUOUS', 'Table "{table}" exists in multiple schemas; specify schemaName in the job.'],
  ['JOB_TABLE_EXISTS', 'Table "{schema}"."{table}" already exists. Pick "existing" mode or choose a new name.'],
  ['JOB_NAME_INVALID', 'A table or column name is missing or not valid'],
  ['JOB_FILE_UNREADABLE', 'The import file could not be read.'],
  ['JOB_FILE_UNREADABLE', 'The file reader answered out of order.'],
  ['JOB_FILE_READER_STOPPED', 'The file reader stopped unexpectedly ({reason}).'],
  ['IMPORT_FILE_PACKED_NOT_CSV', 'This file is a packed document (for example an Excel workbook), not CSV text. Upload it with its .xlsx extension, or save it from Excel as "CSV UTF-8".'],
  ['IMPORT_FILE_PACKED_NOT_JSON', 'This file is a packed document (for example an Excel workbook), not JSON text. Export the data as JSON text and upload that.'],
  ['IMPORT_FILE_BINARY', 'This file does not look like {format} text (it contains binary data). Check that you picked the right file.'],
  ['IMPORT_FILE_SPREADSHEET', 'This spreadsheet could not be opened: {reason}.'],
  ['IMPORT_FILE_JSON_VALUE', 'The JSON file holds a single value, not records.'],
  ['IMPORT_FILE_JSON_LINE', 'The JSON file could not be parsed (line {line#}: {reason}). Expected an array of objects, or one JSON object per line.'],
  ['IMPORT_FILE_JSON_RECORDS', 'Every record in the JSON file must be an object (or every record an array).'],
  ['IMPORT_FILE_OVER_LIMIT', '{format} files are limited to {max#} MB. Split the file, or convert it to CSV for larger imports.'],
  ['IMPORT_FILE_QUOTE_OPEN', 'A quoted value that starts with {start} is never closed, so the rest of the file reads as one row. Check the quotation marks at that place.'],
  ['IMPORT_FILE_SPREADSHEET_TOO_BIG', 'This spreadsheet is too large to be read in one piece. Save it as CSV and import that: CSV files are read piece by piece and may be much larger.'],
  ['IMPORT_FILE_JSON_TOO_BIG', 'This JSON file is too large to be read in one piece. Save it as CSV and import that: CSV files are read piece by piece and may be much larger.'],

  // Export
  ['JOB_DUMP_FAILED', 'pg_dump failed: {reason}'],
  ['JOB_DUMP_MISSING', 'The database dump is missing from the export; refusing to write a backup without it'],
];
