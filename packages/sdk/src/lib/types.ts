// ── Client options ──────────────────────────────────────

export const BASEFYIO_DEFAULT_API_URL = 'https://api.basefyio.com';

export interface BasefyioClientOptions {
  /** Platform API URL. Defaults to BASEFYIO_API_URL env (fallback: KOLAYBASE_API_URL) or https://api.basefyio.com */
  apiUrl?: string;
  /** Project ID. Defaults to BASEFYIO_PROJECT_ID env (fallback: KOLAYBASE_PROJECT_ID). */
  projectId?: string;
  /** Anon or service key. Defaults to BASEFYIO_ANON_KEY env (fallback: KOLAYBASE_ANON_KEY). */
  apiKey?: string;
  /**
   * Host that caches public bucket files (for example https://cdn.basefyio.com). When set,
   * `storage.from(bucket).getPublicUrl()` returns links on this host so repeat reads are served
   * from the CDN. Only public buckets are cached; private files always come from the API.
   */
  cdnUrl?: string;
  autoRefreshToken?: boolean;
  headers?: Record<string, string>;
  /** Where the signed-in session is kept between page loads (#329). Off unless asked for. */
  auth?: AuthPersistenceOptions;
}

/**
 * A place to keep the session. `localStorage` fits as is; a cookie store (Next.js
 * `cookies()`, an Express request) fits by wrapping its get / set / delete. Every
 * method may return a Promise, so server-side and async stores work too.
 */
export interface SessionStorageAdapter {
  getItem(key: string): string | null | undefined | Promise<string | null | undefined>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export interface AuthPersistenceOptions {
  /**
   * Keep the session across reloads. Default false: the session lives in memory, as before.
   * True with no `storage` uses `window.localStorage` in a browser and memory elsewhere.
   */
  persistSession?: boolean;
  /** Your own store (cookies for SSR, AsyncStorage, …). Giving one turns persistence on. */
  storage?: SessionStorageAdapter;
  /** The key the session is stored under. Default `basefyio.auth.<projectId>`. */
  storageKey?: string;
}

// ── Generic response wrapper ────────────────────────────

export interface BasefyioResponse<T> {
  data: T | null;
  error: BasefyioError | null;
}

export interface BasefyioError {
  message: string;
  status?: number;
  code?: string;
}

// ── Auth types ──────────────────────────────────────────

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: string;
  userId?: string;
  emailVerified?: boolean;
  /** Keycloak's id_token (social sign-in): lets signOut({ redirectTo }) skip the confirmation page. */
  idToken?: string;
  /** The app's own `state` from signInWithProvider, returned unchanged by handleProviderCallback. */
  state?: string;
}

/**
 * What signUp answers. With e-mail verification required the address is unconfirmed
 * (`verificationRequired: true`); when the project also holds sign-in until it is confirmed,
 * there are no tokens: call verifyEmail, then signIn.
 */
export interface SignUpResult extends Partial<AuthTokens> {
  userId?: string;
  emailVerified?: boolean;
  verificationRequired?: boolean;
}

export type OAuthPrompt = 'login' | 'select_account' | 'consent' | 'none';

export interface SignInWithProviderOptions {
  /** A registered redirect URL of the project; its query string is kept. */
  redirectTo?: string;
  /** Passed to the provider: login (sign in again), select_account, consent, none (no page; error if no session). */
  prompt?: OAuthPrompt;
  /** Your own value (1-512 of A-Z a-z 0-9 - . _ ~), returned in the callback. */
  state?: string;
}

/** A social sign-in that came back without a session. */
export interface ProviderCallbackError {
  /** access_denied | login_required | interaction_required | consent_required | missing_profile | temporarily_unavailable | oauth_failed | mfa_required */
  error: string;
  description?: string;
  state?: string;
  /** With `mfa_required`: the challenge to finish with verifyMfa (the account has an authenticator app). */
  mfa?: {
    challengeId: string;
    methods: Array<'totp' | 'recovery'>;
    expiresIn: number;
    enrollmentRequired: boolean;
  };
}

export interface SignUpCredentials {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  /** CAPTCHA token from the project's widget, when the project turned bot protection on. */
  captchaToken?: string;
}

export interface SignInCredentials {
  email: string;
  password: string;
  /** CAPTCHA token from the project's widget, when the project turned bot protection on. */
  captchaToken?: string;
}

/** Options for the email-only auth calls; `captchaToken` is needed only when the project turned bot protection on. */
export interface CaptchaOptions {
  captchaToken?: string;
}

export interface User {
  sub: string;
  email: string;
  preferred_username: string;
  email_verified?: boolean;
  [key: string]: unknown;
}

export interface Session {
  user: User;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Present after a social sign-in; used by signOut({ redirectTo }). */
  idToken?: string;
}

export interface VerifyEmailResult {
  message: string;
}

export interface ForgotPasswordResult {
  message: string;
}

export interface ResetPasswordResult {
  message: string;
}

export interface MagicLinkResult {
  message: string;
}

export interface MagicLinkVerifyResult {
  message: string;
  /** Only when the address was sent with the code. */
  userId?: string;
  /** Only when the address was sent with the code. */
  email?: string;
  emailVerified: boolean;
}

export interface ChangeEmailResult {
  message: string;
}

export interface ConfirmChangeEmailResult {
  message: string;
  newEmail: string;
}

export interface ReauthResult {
  message: string;
}

export interface ReauthVerifyResult {
  message: string;
  userId: string;
  verified: boolean;
}

export interface InviteUserResult {
  message: string;
}

export interface OAuthRedirectResult {
  url: string;
  provider: string;
}

export type OAuthProvider = 'google' | 'github';

/** Options for registerPasskey: where the hosted login sends the browser back, and your own state. */
export interface RegisterPasskeyOptions {
  redirectTo?: string;
  state?: string;
}

/** A passkey the signed-in user registered on the project's hosted login page. */
export interface Passkey {
  id: string;
  label: string | null;
  createdAt: string | null;
}

export type AuthChangeEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'EMAIL_VERIFIED' | 'EMAIL_CHANGED';
export type AuthChangeListener = (event: AuthChangeEvent, session: Session | null) => void;

// ── Database types ──────────────────────────────────────

export interface TableInfo {
  name: string;
  schema: string;
  rowCount?: number;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimary: boolean;
}

export interface SqlResult {
  rows: Record<string, unknown>[];
  fields?: { name: string; dataTypeID?: number }[];
  rowCount: number;
}

export type FilterOperator =
  | 'eq' | 'neq'
  | 'gt' | 'gte' | 'lt' | 'lte'
  | 'like' | 'ilike'
  | 'is' | 'in'
  | 'not';

export interface Filter {
  column: string;
  operator: FilterOperator;
  value: unknown;
  negate?: boolean;
}

export interface OrFilter {
  column: string;
  operator: FilterOperator;
  value: unknown;
  negate?: boolean;
}

export interface OrderClause {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
}

// ── Storage types ───────────────────────────────────────

export interface StorageBucket {
  id: string;
  name: string;
  public: boolean;
  createdAt: string;
  objectCount: number;
  totalSize: number;
  /** Largest file the bucket accepts, in bytes; null = no bucket limit. */
  fileSizeLimit?: number | null;
  /** Media types the bucket accepts (`image/png`, `image/*`, `*\/*`); null = any type. */
  allowedMimeTypes?: string[] | null;
}

/**
 * Upload limits of a bucket. Checked on every upload (413 over the size, 415 for another type),
 * never against files already stored.
 */
export interface BucketLimitOptions {
  /** Bytes (`5242880`) or a size string with binary units (`'5MB'`, `'1.5 GB'`); `null` removes the limit. */
  fileSizeLimit?: number | string | null;
  /** e.g. `['image/png', 'image/*']`; `null` or `[]` accepts any type. */
  allowedMimeTypes?: string[] | null;
}

export interface CreateBucketOptions extends BucketLimitOptions {
  /** Readable by anyone at its URL (default false). */
  public?: boolean;
}

/** Send at least one field; a field left out keeps its current value. */
export interface UpdateBucketOptions extends BucketLimitOptions {
  public?: boolean;
}

export interface StorageObject {
  name: string;
  prefix?: string;
  size: number;
  lastModified: string;
  etag?: string;
}

export interface UploadOptions {
  contentType?: string;
}

export interface SignedUrlOptions {
  expiresIn?: number;
}
