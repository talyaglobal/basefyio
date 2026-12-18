export { createClient, BasefyioClient } from './BasefyioClient.js';
export type { RpcRows } from './BasefyioClient.js';
export { QueryBuilder, OrConditionBuilder } from './modules/database.js';
export { StorageClient, StorageBucketApi } from './modules/storage.js';
export { AuthClient, defaultSessionStorage } from './modules/auth.js';
export type {
  MfaChallenge,
  SignInResponse,
  SignInWithTotp,
  MfaEnrollment,
  MfaEnrollmentResult,
  MfaStatus,
  AnonymousUpgradeCredentials,
} from './modules/auth.js';
export { TableClient } from './modules/table.js';
export type { TableChangeEvent, TableSubscription, TableFindManyOptions } from './modules/table.js';
export { ChangeSubscription } from './modules/changes.js';
export type { ChangeEvent, ChangeType } from './modules/changes.js';
export { CollectionManager, CollectionClient, DocumentQuery } from './modules/collection.js';

export { VERSION } from './lib/version.js';
export { BASEFYIO_DEFAULT_API_URL } from './lib/types.js';

export type {
  BasefyioClientOptions,
  SessionStorageAdapter,
  AuthPersistenceOptions,
  BasefyioResponse,
  BasefyioError,
  AuthTokens,
  SignUpResult,
  SignInWithProviderOptions,
  RegisterPasskeyOptions,
  Passkey,
  OAuthPrompt,
  ProviderCallbackError,
  SignUpCredentials,
  SignInCredentials,
  CaptchaOptions,
  User,
  Session,
  AuthChangeEvent,
  AuthChangeListener,
  TableInfo,
  ColumnInfo,
  SqlResult,
  FilterOperator,
  Filter,
  OrFilter,
  OrderClause,
  StorageBucket,
  BucketLimitOptions,
  CreateBucketOptions,
  UpdateBucketOptions,
  StorageObject,
  UploadOptions,
  SignedUrlOptions,
} from './lib/types.js';

export type {
  CollectionInfo,
  Document,
  DocumentListResult,
  NoSqlFilter,
  FindManyOptions,
  CollectionsProxy,
  CollectionChangeEvent,
  CollectionChangeType,
  CollectionSubscription,
} from './modules/collection.js';

export { DataEngineClient, EntityClient, DataEngineQuery, VectorConfigClient } from './modules/data-engine.js';

export type {
  DataEngineDocument,
  DataEnginePage,
  EntityInfo,
  DataEngineFilter,
  DataEngineSort,
  VectorConfig,
  VectorConfigInput,
  VectorReembedState,
  VectorStatus,
  VectorInfo,
  VectorSearchOptions,
  VectorSearchHit,
  VectorSearchResult,
} from './modules/data-engine.js';

export { RealtimeClient } from './modules/realtime.js';
export type {
  RealtimeChangePayload,
  RealtimeChangeType,
  RealtimeSubscribeOptions,
  RealtimeSubscription,
} from './modules/realtime.js';

export { RealtimeChannel } from './modules/realtime.js';
export type {
  RealtimeClientOptions,
  RealtimeTransport,
  RealtimeChannelOptions,
  RealtimeBroadcastMessage,
  RealtimePresenceEvent,
  RealtimePresenceMember,
  RealtimeReady,
  RealtimeWarning,
  RealtimeSource,
} from './modules/realtime.js';

export type {
  ImageTransform,
  PublicUrlOptions,
  ResumableUploadOptions,
  UploadProgress,
  UploadSession,
  StoragePolicyMode,
  StoragePolicy,
  SetStoragePolicyInput,
} from './modules/storage.js';

export {
  FunctionsClient,
  FunctionsError,
  FunctionsRelayError,
  FunctionsHttpError,
  FunctionsTransportError,
  DEFAULT_FUNCTIONS_TIMEOUT_MS,
} from './modules/functions.js';
export type {
  FunctionInvokeOptions,
  FunctionsHttpMethod,
  FunctionsErrorKind,
  FunctionsResult,
  FunctionsStreamResult,
} from './modules/functions.js';
