import { coded, type CodedError } from '../../common/errors/coded';

/**
 * The codes of the fixed texts of a source check or start. These texts travel as plain messages (a SourceError
 * read in the worker, a constant shared by the sources) and become an HTTP answer in many places, so the code is
 * found by the text, in `migrationRefusal`. A new fixed text belongs here and in the dashboard's serverErrors.json.
 */
const TEXTS: readonly CodedError[] = [
  coded('MIGRATIONS_UNAVAILABLE', 'Migrations are temporarily unavailable. Try again shortly.'),
  coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'),
  coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'),
  coded('MIGRATION_TEAM_BUSY', 'A migration is already running for this team. Wait for it to finish, then start the next one.'),
  coded('MIGRATION_CHECK_TEAM_BUSY', 'Another connection check or start is running for this team. Try again shortly.'),
  coded('MIGRATION_CHECK_RUNNING', 'A connection check is already running for you. Wait for it to finish, then try again.'),
  coded('MIGRATION_CHECK_LIMITED', 'Too many connection checks. Try again in a minute (at most 10 per minute).'),
  coded('MIGRATION_START_LIMITED', 'Too many migrations started. Try again in 10 minutes.'),
  coded('MIGRATION_TARGETS_LIMITED', 'This team has checked 20 different source servers today. Try again tomorrow.'),
  coded('MIGRATION_CHECK_TOO_SLOW', 'The check took longer than 2 minutes and was stopped. Try again, or sample fewer documents per collection.'),
  coded('MIGRATION_FIRESTORE_CHECK_TOO_SLOW', 'The Firestore check took longer than 90 seconds and was stopped. Try again, or sample fewer documents per collection.'),
  coded('MIGRATION_CHOOSE_DATABASE', 'Choose the database to migrate: test the connection to list the databases on the server, then pick one.'),
  coded('SOURCE_CREDENTIALS_DID_NOT_CONNECT', 'could not connect with these credentials'),

  coded('SOURCE_CONNECT_FAILED', 'Could not connect to the server. Check the address, that it accepts connections from basefyio, and its certificate.'),
  coded('SOURCE_LOGIN_REFUSED', 'The server refused the user name, password or database name.'),
  coded('SOURCE_LOGIN_OR_ACCESS_REFUSED', 'The server refused the user name or password, or the user may not read this database.'),
  coded('SOURCE_NOT_SUPPORTED', 'This server or connection string is not supported.'),
  coded('SOURCE_VERSION_NOT_SUPPORTED', 'This server version cannot be migrated.'),
  coded('SOURCE_MYSQL_VERSION', 'This server version cannot be migrated: MySQL 5.7 or newer, or MariaDB 10.3 or newer, is needed.'),
  coded('SOURCE_MSSQL_VERSION', 'This server version cannot be migrated: SQL Server 2016 or newer, Azure SQL Database or Azure SQL Managed Instance is needed.'),
  coded('SOURCE_SENT_TOO_MUCH', 'The source sent more data than allowed.'),
  coded('SOURCE_SCHEMA_COPY_NOT_AVAILABLE', 'The schema copy is not available on this server right now.'),
  coded('SOURCE_POCKETBASE_LOGIN_REFUSED', 'PocketBase refused the superuser email and password, or the token.'),
  coded('SOURCE_NOT_POCKETBASE', 'The server answered, but not as a PocketBase server this migration reads.'),
  coded('SOURCE_POCKETBASE_NOT_SUPERUSER', 'This login cannot list the collections: the migration needs a PocketBase superuser.'),
  coded('SOURCE_APPWRITE_KEY_REFUSED', 'Appwrite refused the API key for this project.'),
  coded('SOURCE_NOT_APPWRITE', 'The server answered, but not as an Appwrite server this migration reads.'),
  coded('SOURCE_APPWRITE_KEY_SCOPES', 'The API key lacks a scope the migration needs: give it databases.read, collections.read, attributes.read and documents.read (read scopes only).'),
  coded('SOURCE_APPWRITE_PROJECT_NOT_FOUND', 'Appwrite has no project with this ID at this endpoint.'),
  coded('SOURCE_APPWRITE_DATABASE_NOT_FOUND', 'The Appwrite project has no database with this ID.'),
  coded('SOURCE_APPWRITE_REQUEST_REFUSED', 'Appwrite refused a request of the migration. Check that the server runs Appwrite 1.0 or newer.'),
  coded('SOURCE_COUCHBASE_LOGIN_REFUSED', 'The cluster refused the user name or password.'),
  coded('SOURCE_COUCHBASE_VERSION', 'The source runs a Couchbase Server version this migration does not read; Couchbase Server 7.0 or newer is needed.'),
  coded('SOURCE_COUCHBASE_NO_ACCESS', 'This user cannot read the bucket. Give it the Data Reader and Query Select roles on the bucket.'),
  coded('SOURCE_COUCHBASE_BUCKET_NOT_FOUND', 'The bucket was not found, or this user cannot see it.'),
  coded('SOURCE_GOOGLE_UNREACHABLE', 'The Google token service could not be reached.'),
  coded('SOURCE_GOOGLE_NO_TOKEN', 'Google did not issue a token for this service account.'),
  coded('SOURCE_FIRESTORE_UNREACHABLE', 'Firestore could not be reached.'),
  coded('SOURCE_FIRESTORE_NO_ACCESS', 'The service account may not read this Firestore database.'),
  coded('SOURCE_FIRESTORE_NOT_FOUND', 'The Firestore database was not found in this project.'),

  coded('SOURCE_INPUT_REQUIRED', 'Enter a connection string, or the host, user and password.'),
  coded('SOURCE_INPUT_BOTH', 'Give either a connection string or the separate fields, not both.'),
  coded('SOURCE_STRING_REQUIRED', 'Enter the connection string.'),
  coded('SOURCE_STRING_INVALID', 'The connection string is not valid.'),
  coded('SOURCE_STRING_NO_HOST', 'The connection string has no host.'),
  coded('SOURCE_STRING_HOST_INVALID', 'The connection string has a host that is not valid.'),
  coded('SOURCE_STRING_HAS_DATABASE', 'The connection string already names a database; leave the database field empty or remove it from the string.'),
  coded('SOURCE_STRING_NOT_POSTGRES', 'The connection string must start with postgresql:// or postgres://.'),
  coded('SOURCE_STRING_NOT_MYSQL', 'The connection string must start with mysql:// or mariadb://.'),
  coded('SOURCE_STRING_NOT_MONGODB', 'The connection string must start with mongodb:// or mongodb+srv://.'),
  coded('SOURCE_STRING_NOT_MSSQL', 'The connection string must start with mssql:// or sqlserver://, or be Server=...;Database=...'),
  coded('SOURCE_STRING_NOT_COUCHBASE', 'The connection string must start with couchbases://.'),
  coded('SOURCE_ONE_HOST', 'Give one host: lists of hosts are not supported.'),
  coded('SOURCE_HOST_REQUIRED', 'Enter the server host name or address.'),
  coded('SOURCE_CLUSTER_HOST_REQUIRED', 'Enter the cluster host name or address.'),
  coded('SOURCE_PORT_INVALID', 'The port must be a number from 1 to 65535.'),
  coded('SOURCE_USER_REQUIRED', 'Enter the user name.'),
  coded('SOURCE_MSSQL_USER_REQUIRED', 'Enter the user name of a SQL Server login.'),
  coded('SOURCE_USER_INVALID', 'The user name is not valid.'),
  coded('SOURCE_DATABASE_REQUIRED', 'Enter the database name.'),
  coded('SOURCE_DATABASE_TO_COPY_REQUIRED', 'Enter the name of the database to copy.'),
  coded('SOURCE_MONGODB_DATABASE_REQUIRED', 'Enter the database to copy.'),
  coded('SOURCE_DATABASE_NAME_INVALID', 'The database name is not valid.'),
  coded('SOURCE_DATABASE_IS_SYSTEM', 'Choose an application database, not admin, local or config.'),
  coded('SOURCE_PASSWORD_TOO_LONG', 'The password is too long.'),
  coded('SOURCE_CA_INVALID', 'The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.'),
  coded('SOURCE_SSLMODE_DISABLE', 'This migration always connects over TLS; remove sslmode=disable and enable TLS on the server.'),
  coded('SOURCE_TLS_REQUIRED', 'This migration always connects over TLS; remove the setting that turns TLS off and enable TLS on the server.'),
  coded('SOURCE_APPWRITE_ENDPOINT_REQUIRED', 'Enter the Appwrite endpoint (https://.../v1).'),
  coded('SOURCE_ENDPOINT_INVALID', 'The endpoint is not valid.'),
  coded('SOURCE_ENDPOINT_NOT_HTTPS', 'The endpoint must start with https://.'),
  coded('SOURCE_APPWRITE_KEY_REQUIRED', 'Enter an API key of the project.'),
  coded('SOURCE_APPWRITE_KEY_INVALID', 'The API key is not valid.'),
];

const BY_TEXT = new Map(TEXTS.map((t) => [t.message, t]));

/** The argument of the exception for `message`: with its code when it is one of the fixed texts, else as it is. */
export function migrationRefusal(message: string): CodedError | string {
  const known = BY_TEXT.get(message);
  return known ? coded(known.code, known.message) : message;
}
