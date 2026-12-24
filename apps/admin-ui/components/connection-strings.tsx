'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { toast } from 'sonner';
import { copyText } from '@/lib/copy-text';
import { z } from '@/lib/zod';
import { api } from '@/lib/api';
import { strongPassword } from '@/lib/strong-password';
import { PageHeader } from '@/components/ui/page-header';
import { useProject } from '@/contexts/project-context';
import type { ConnectionSecrets, ConnectionStrings, DatabaseTlsStatus } from '@/lib/types';
import { dbTlsClients, type DbTlsClientId, type DbTlsMode } from '@/lib/db-tls-examples';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { ApiKeysPanel } from '@/components/api-keys-panel';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Key,
  Link2,
  Shield,
  Globe,
  Terminal,
  Code,
  Layers,
  Sparkles,
  RefreshCw,
  UserPlus,
  Users,
} from 'lucide-react';

interface ConnectionStringsViewProps {
  projectId: string;
}

type FrameworkPreset = 'nextjs' | 'vite' | 'react-native' | 'node';
type RawEditorFormat = 'env' | 'json';

const passwordSchema = z
  .string()
  .min(8, 'min')
  .regex(/[a-z]/, 'lowercase')
  .regex(/[A-Z]/, 'uppercase')
  .regex(/[0-9]/, 'number')
  .regex(/[^A-Za-z0-9]/, 'special')
  .regex(/^\S+$/, 'spaces');

/** The schema's messages are keys of connectPage.password. */
type PasswordRule = 'min' | 'lowercase' | 'uppercase' | 'number' | 'special' | 'spaces' | 'invalid';

function getHostnameFromUrl(value: string): string | null {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

/** Dotenv-style line without wrapping the value in quotes (clean copy-paste for .env). */
function formatDotenvLine(key: string, value: string): string {
  return `${key}=${value}`;
}

/** When API returns localhost DB but publicBaseUrl is a real host, rewrite URIs for remote dev. */
function rewriteLocalhostInPgUri(uri: string, replacementHost: string | null): string {
  if (!replacementHost) return uri;
  try {
    const u = new URL(uri);
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return uri;
    u.hostname = replacementHost;
    return u.toString();
  } catch {
    return uri;
  }
}

function frameworkPresetLabel(preset: FrameworkPreset): string {
  switch (preset) {
    case 'nextjs':
      return 'Next.js';
    case 'vite':
      return 'Vite';
    case 'react-native':
      return 'React Native (Expo)';
    case 'node':
      return 'Node.js';
    default:
      return preset;
  }
}

/** True when both connection strings lead to the same host and port, so "direct" is the pooler too. */
function sameDbEndpoint(a: string, b: string): boolean {
  const endpoint = (uri: string) => uri.slice(uri.lastIndexOf('@') + 1).split(/[/?]/)[0];
  return endpoint(a) === endpoint(b);
}

/**
 * Short, actionable prompt for AI assistants: same env as Raw Editor + migration + REST rules.
 */
function buildAiQuickConnectPrompt(
  envBlockOneLinePerVar: string,
  frameworkPreset: FrameworkPreset,
  directIsPooler: boolean,
): string {
  const stack = frameworkPresetLabel(frameworkPreset);
  return `You are helping in the user's repo. This project uses **basefyio** as its database and backend. All data lives on basefyio — there is NO local database.

## CRITICAL — No local database
- The database is **hosted on basefyio** (see DATABASE_URL below). Do **NOT** create, install, or run a local PostgreSQL / SQLite / MySQL / Docker database.
- Do **NOT** run \`docker-compose up\`, \`docker run postgres\`, or any command that starts a local database server.
- Do **NOT** change DATABASE_URL to \`localhost\`, \`127.0.0.1\`, or any local address. The URL below points to the user's live basefyio project — use it as-is.
- Do **NOT** create a new database. The database already exists on basefyio and may contain production data.
- If a tool suggests "creating a database first", skip that step — the database is already provisioned.

## 0) Authentication — read this first
- Do **not** install, docker-compose, or run a **separate auth server** inside the user's project. There is **no** local auth requirement.
- **basefyio is the auth surface**: sign-in and API access go through basefyio (the base URL and anon/service keys in the env block). Implement login and protected calls using basefyio as the backend auth provider.
- **JavaScript / TypeScript apps**: use the official **basefyio-js** SDK (\`npm install basefyio-js\`, then \`createClient\` with \`apiUrl\`, \`projectId\`, and \`apiKey\` from the env block). Use **\`basefyio.auth\`** for authentication.
- Do **not** tell the user to provision a separate auth server, import realms, or stand up a separate identity provider.

## 1) Environment variables (copy exactly — no quotes around values)
${envBlockOneLinePerVar}

## 2) Stack preset
${stack} (use the env names above; do not rename keys unless the framework strictly requires it).

## 3) Prisma / Drizzle / ORM — migrations and schema
- \`DATABASE_URL\` is the connection-pooled endpoint (for queries at runtime).
- \`DIRECT_URL\` is the connection for migrations (\`prisma migrate\`, \`prisma db push\`, \`drizzle-kit push\`).${directIsPooler ? ' In this project it is the same pooled endpoint as `DATABASE_URL`.' : ' It bypasses the connection pooler.'}
- Both point to the **remote basefyio database** — never replace them with local URLs.
- Run migrations against the remote database: \`npx prisma migrate dev\`, \`npx prisma db push\`, or \`npx drizzle-kit push\`.
- The basefyio database already has the \`public\` schema ready. Your ORM creates tables there.
- **Prisma schema example:**
  \`\`\`prisma
  datasource db {
    provider  = "postgresql"
    url       = env("DATABASE_URL")
    directUrl = env("DIRECT_URL")
  }
  \`\`\`
- After adding/changing models, run \`npx prisma db push\` (or \`migrate dev\`) — this runs against basefyio, not a local DB.
- To inspect existing tables: \`npx prisma db pull\` — this introspects the remote basefyio database.

## 4) REST / basefyio API
- **JS/TS (preferred):** use **basefyio-js** \`createClient\` with the env block; use \`basefyio.from(...)\` for tables and \`basefyio.auth\` for auth.
- **Existing supabase-js / postgrest-js code** keeps working: the REST API answers in the PostgREST format when it sees their headers. Do not rewrite it; point it at the API URL and use the anon key. basefyio-js is preferred for new code.
- **Raw HTTP:** send the \`apikey\` header with the project's anon or service key, per API docs.
- Service role key: server-side only; never expose to client bundles or public repos.

## 5) External database tools
The user can also connect to their basefyio database from pgAdmin, DBeaver, DataGrip, TablePlus, or \`psql\` using the host, port, database, user, and password from DATABASE_URL. The database is reachable over the internet; if the project restricts direct connections (Settings > Network access), connect from an allowed address.

## 6) Official documentation
- Docs home: https://docs.basefyio.com
- API reference: https://docs.basefyio.com/api
- SDK: https://docs.basefyio.com/sdk
- CLI: https://docs.basefyio.com/cli
- External DB access: https://docs.basefyio.com/connect

## 7) CORS / CSP
If the browser blocks the API origin, fix connect-src / CORS or use a same-origin proxy — do not change the basefyio URLs.

## 8) Do NOT
- Create or start a local database (PostgreSQL, SQLite, MySQL, Docker)
- Change DATABASE_URL or DIRECT_URL to localhost
- Echo full secrets in your reply
- Invent fake values or commit .env to git
- Install the Supabase CLI or run a local Supabase stack`;
}

function CopyBlock({
  label,
  value,
  icon: Icon,
  mono = true,
}: {
  label: string;
  value: string;
  icon?: React.ElementType;
  mono?: boolean;
}) {
  const t = useTranslations('connectPage');
  const tCopy = useTranslations('common.copy');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(tCopy('done', { label }));
    } catch {
      toast.error(t('copyBlocked'));
    }
  }

  return (
    <div className="rounded-md border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          {Icon && <Icon className="h-4 w-4 text-muted-foreground" />}
          {label}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={copy}
          className="h-7 px-2 text-xs"
        >
          <Copy className="mr-1.5 h-3 w-3" />
          {t('copy')}
        </Button>
      </div>
      <div className="px-4 py-3">
        <code className={`text-sm break-all ${mono ? 'font-mono' : ''}`}>
          {value}
        </code>
      </div>
    </div>
  );
}

/** What a masked value shows on screen. */
const MASK = '••••••••••••';

/** `[YOUR-PASSWORD]` (the API's placeholder) shown as dots. */
function maskUri(uri: string): string {
  return uri.replace('[YOUR-PASSWORD]', '••••••••');
}

/**
 * A credential: masked by default. Reveal and Copy fetch the value on demand (each fetch is
 * recorded in the project's activity log) and keep it in memory only.
 */
function SecretCopyBlock({
  label,
  value,
  masked,
  icon: Icon,
  canReveal,
  onReveal,
}: {
  label: string;
  /** The value once revealed; null while masked or when it may not be shown. */
  value: string | null | undefined;
  masked: string;
  icon?: React.ElementType;
  canReveal: boolean;
  /** Fetches the credentials; resolves to this block's value, or null. */
  onReveal: () => Promise<string | null>;
}) {
  const t = useTranslations('connectPage');
  const tCopy = useTranslations('common.copy');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  // Values dropped after a rotation are fetched again; hide until then.
  useEffect(() => {
    if (!value) setVisible(false);
  }, [value]);

  async function resolve(): Promise<string | null> {
    if (value) return value;
    setBusy(true);
    try {
      return await onReveal();
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    if (visible) {
      setVisible(false);
      return;
    }
    if (await resolve()) setVisible(true);
  }

  async function copy() {
    const v = await resolve();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      toast.success(tCopy('done', { label }));
    } catch {
      toast.error(t('copyBlocked'));
    }
  }

  return (
    <div className="rounded-md border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          {Icon && <Icon className="h-4 w-4 text-muted-foreground" />}
          {label}
        </div>
        {canReveal && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void toggle()}
              disabled={busy}
              className="h-7 px-2 text-xs"
              aria-label={visible ? t('secret.hideLabel', { label }) : t('secret.revealLabel', { label })}
            >
              {visible ? <EyeOff className="mr-1.5 h-3 w-3" /> : <Eye className="mr-1.5 h-3 w-3" />}
              {visible ? t('secret.hide') : t('secret.reveal')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void copy()} disabled={busy} className="h-7 px-2 text-xs">
              <Copy className="mr-1.5 h-3 w-3" />
              {t('copy')}
            </Button>
          </div>
        )}
      </div>
      <div className="px-4 py-3">
        <code className="text-sm break-all font-mono">{visible && value ? value : masked}</code>
      </div>
    </div>
  );
}

function CodeExample({
  label,
  language,
  code,
}: {
  label: string;
  language: string;
  code: string;
}) {
  const t = useTranslations('connectPage');
  const tCopy = useTranslations('common.copy');
  function copy() {
    void copyText(code, tCopy('done', { label }));
  }

  return (
    <div className="rounded-md border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Code className="h-4 w-4 text-muted-foreground" />
          {label}
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {language}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={copy}
          className="h-7 px-2 text-xs"
        >
          <Copy className="mr-1.5 h-3 w-3" />
          {t('copy')}
        </Button>
      </div>
      <pre tabIndex={0} aria-label={t('codeSample')} className="overflow-x-auto px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <code className="text-sm font-mono text-muted-foreground whitespace-pre">
          {code}
        </code>
      </pre>
    </div>
  );
}

/** The words for each choice; `directLimit` is the API's per-project cap on direct sessions, when it gives one. */
function useDbTlsModeCopy(directLimit: number | null | undefined): (mode: DbTlsMode) => { label: string; use: string } {
  const t = useTranslations('connectPage.mode');
  // The cap is counted on each API replica and a platform-wide cap applies as well, so it is worded as a limit, not as a guarantee.
  return (mode) =>
    mode === 'pooler'
      ? { label: t('pooler'), use: t('poolerUse') }
      : { label: t('direct'), use: t('directUse', { capped: directLimit ? 'yes' : 'no', limit: String(directLimit) }) };
}

/**
 * The verified (verify-full) strings on the project's own database host. Rendered only when the API says the
 * path is live; with the feature off nothing of this exists on the page.
 */
function VerifiedConnection({
  conn,
  status,
  secrets,
  canReveal,
  ensureSecrets,
}: {
  conn: ConnectionStrings;
  status: DatabaseTlsStatus;
  secrets: ConnectionSecrets | null;
  canReveal: boolean;
  ensureSecrets: () => Promise<ConnectionSecrets | null>;
}) {
  const options = (['pooler', 'direct'] as DbTlsMode[]).filter((m) => (m === 'direct' ? conn.directUri : conn.verifiedPoolerUri));
  const t = useTranslations('connectPage.verified');
  const tMode = useTranslations('connectPage.mode');
  const modeText = useDbTlsModeCopy(status.direct.maxConnections);
  const [picked, setPicked] = useState<DbTlsMode | null>(null);
  const [clientId, setClientId] = useState<DbTlsClientId>('psql');
  const mode: DbTlsMode = picked && options.includes(picked) ? picked : options[0];
  if (!mode || !status.caDownloadUrl) return null;

  const masked = (mode === 'direct' ? conn.directUri : conn.verifiedPoolerUri) as string;
  const revealed = mode === 'direct' ? secrets?.directUri : secrets?.verifiedPoolerUri;
  const certFile = status.rootCertFile;
  const modeCopy = modeText(mode);
  const clients = dbTlsClients({ uri: masked, mode, rootCertFile: certFile });
  const client = clients.find((c) => c.id === clientId) ?? clients[0];

  return (
    <section id="verified-connection" className="space-y-3 scroll-mt-4" data-testid="verified-connection" aria-labelledby="verified-connection-title">
      <h2 id="verified-connection-title" tabIndex={-1} className="flex items-center gap-2 text-lg font-semibold focus-visible:outline-none">
        <Shield className="h-5 w-5" aria-hidden="true" />
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t.rich('intro', { code: (c) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{c}</code> })}
      </p>

      {options.length > 1 ? (
        <fieldset className="min-w-0">
          <legend className="sr-only">{t('endpoint')}</legend>
          <div className="inline-flex rounded-lg border bg-muted/40 p-1" data-testid="verified-mode">
            {options.map((m) => (
              <label key={m} className="relative">
                <input
                  type="radio"
                  name="verified-mode"
                  value={m}
                  checked={mode === m}
                  onChange={() => setPicked(m)}
                  className="peer sr-only"
                />
                <span
                  className={cn(
                    'block cursor-pointer rounded-md px-4 py-1.5 text-sm transition-colors',
                    'peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1',
                    mode === m ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {modeText(m).label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <p className="text-sm text-muted-foreground" data-testid="verified-mode-use">
        {options.length === 1 ? <strong className="font-medium text-foreground">{tMode('label', { mode: modeCopy.label })}</strong> : null}
        {modeCopy.use}
      </p>

      <SecretCopyBlock
        label={t('uri', { mode })}
        value={revealed}
        masked={maskUri(masked)}
        icon={Link2}
        canReveal={canReveal}
        onReveal={async () => {
          const v = await ensureSecrets();
          return (mode === 'direct' ? v?.directUri : v?.verifiedPoolerUri) ?? null;
        }}
      />

      <div className="space-y-3 rounded-md border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t('certificate')}</p>
            <p className="text-xs text-muted-foreground">
              {t.rich('savedAs', { file: certFile ?? '', code: (c) => <code className="rounded bg-muted px-1 py-0.5">{c}</code> })}
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="gap-2">
            <a href={status.caDownloadUrl} download={certFile}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('download')}
            </a>
          </Button>
        </div>
        {status.caFingerprintSha256 ? (
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t('fingerprint')}</p>
            <code className="block break-all text-xs" data-testid="ca-fingerprint">{status.caFingerprintSha256}</code>
            <p className="mt-1 text-xs text-muted-foreground">
              {t.rich('check', { file: certFile ?? '', code: (c) => <code className="break-all rounded bg-muted px-1 py-0.5">{c}</code> })}
              {status.caExpiresAt ? <> {t('validUntil', { date: formatDateTime(status.caExpiresAt) })}</> : null}
            </p>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t.rich('ci', { file: certFile ?? '', url: status.caDownloadUrl, code: (c) => <code className="break-all rounded bg-muted px-1 py-0.5">{c}</code> })}
        </p>
      </div>

      <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-[260px_1fr] sm:items-center">
          <Select value={client.id} onValueChange={(v) => setClientId(v as DbTlsClientId)}>
            <SelectTrigger aria-label={t('clientExample')}>
              <SelectValue placeholder={t('selectClient')} />
            </SelectTrigger>
            <SelectContent>
              {clients.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {client.note ? <p className="text-xs text-muted-foreground" data-testid="client-note">{t(`note.${client.note}`, { file: certFile ?? '' })}</p> : null}
        </div>
        <CodeExample label={client.label} language={client.language} code={client.code} />
      </div>
    </section>
  );
}

/**
 * A database role's verify-full strings (pooler and/or direct). Each one is rendered only when the API sent it;
 * the secret comes from the same reveal as every other credential.
 */
function RoleVerifiedUris({
  readonly,
  uris,
  revealed,
  canReveal,
  onReveal,
}: {
  readonly?: boolean;
  uris: { pooler?: string | null; direct?: string | null };
  revealed: { pooler?: string | null; direct?: string | null } | undefined;
  canReveal: boolean;
  onReveal: (kind: 'pooler' | 'direct') => Promise<string | null>;
}) {
  const t = useTranslations('connectPage.roleUris');
  return (
    <>
      {uris.pooler ? (
        <SecretCopyBlock
          label={t(readonly ? 'readonlyPooler' : 'pooler')}
          value={revealed?.pooler}
          masked={maskUri(uris.pooler)}
          icon={Link2}
          canReveal={canReveal}
          onReveal={() => onReveal('pooler')}
        />
      ) : null}
      {uris.direct ? (
        <SecretCopyBlock
          label={t(readonly ? 'readonlyDirect' : 'direct')}
          value={revealed?.direct}
          masked={maskUri(uris.direct)}
          icon={Link2}
          canReveal={canReveal}
          onReveal={() => onReveal('direct')}
        />
      ) : null}
    </>
  );
}

export function ConnectionStringsView({
  projectId,
}: ConnectionStringsViewProps) {
  const { project } = useProject();
  const t = useTranslations('connectPage');
  const tErrors = useTranslations('errors');
  const [conn, setConn] = useState<ConnectionStrings | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'raw' | 'basefyio'>('raw');
  const [framework, setFramework] = useState<FrameworkPreset>('nextjs');
  const [rawEditorFormat, setRawEditorFormat] = useState<RawEditorFormat>('env');
  const [nextPassword, setNextPassword] = useState('');
  const [rotatingPassword, setRotatingPassword] = useState(false);
  const [showKeycloakDetails, setShowKeycloakDetails] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [readonlyBusy, setReadonlyBusy] = useState(false);
  const [limitBusy, setLimitBusy] = useState(false);
  const [extraRoleBusy, setExtraRoleBusy] = useState<Record<string, boolean>>({});
  const [showCreateExtraRole, setShowCreateExtraRole] = useState(false);
  const [extraRoleLabel, setExtraRoleLabel] = useState('');
  const [extraRoleMemberOf, setExtraRoleMemberOf] = useState('none');
  const [extraRoleName, setExtraRoleName] = useState('');
  const [rolePrefix, setRolePrefix] = useState<{ prefix: string | null; locked: boolean } | null>(null);
  const [prefixDraft, setPrefixDraft] = useState('');
  const [savingPrefix, setSavingPrefix] = useState(false);
  const [creatingExtraRole, setCreatingExtraRole] = useState(false);
  // The credentials in clear, fetched on demand (#14) and kept in memory for this page only.
  const [secrets, setSecrets] = useState<ConnectionSecrets | null>(null);
  // The CA and its fingerprint; asked for only when the connection details say a verified path is live.
  const [tlsStatus, setTlsStatus] = useState<DatabaseTlsStatus | null>(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    api.projects
      .connect(projectId)
      .then((c) => { if (live) setConn(c); })
      .catch((err) => { if (live) toast.error(errorText(err, tErrors)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, attempt]);

  const verifiedLive = Boolean(conn?.databaseTls?.certificateReady && (conn.directUri || conn.verifiedPoolerUri));
  useEffect(() => {
    if (!verifiedLive) {
      setTlsStatus(null);
      return;
    }
    let live = true;
    api.databaseTls.get(projectId).then((s) => { if (live) setTlsStatus(s); }).catch(() => { if (live) setTlsStatus(null); });
    return () => { live = false; };
  }, [projectId, verifiedLive]);

  // Verified strings and the CA download appear only while the API says they are available.
  const verifiedShown = verifiedLive && !!tlsStatus?.available && !!tlsStatus.caDownloadUrl;
  // The pointer on the Raw Editor tab opens the section: switch tab, then scroll to it and move focus there.
  const [jumpToVerified, setJumpToVerified] = useState(0);
  useEffect(() => {
    if (!jumpToVerified || activeTab !== 'basefyio' || !verifiedShown) return;
    const heading = document.getElementById('verified-connection-title');
    if (!heading) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    heading.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    heading.focus({ preventScroll: true });
  }, [jumpToVerified, activeTab, verifiedShown]);

  const canManageRoles = Boolean(conn?.canResetDbPassword);
  useEffect(() => {
    if (!canManageRoles) return;
    api.projects.getRolePrefix(projectId).then(setRolePrefix).catch(() => setRolePrefix(null));
  }, [projectId, canManageRoles]);

  const isLocalPublicBase = conn
    ? /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(conn.publicBaseUrl)
    : false;

  useEffect(() => {
    if (!loading && activeTab === 'raw' && isLocalPublicBase) {
      toast.warning(t('publicBaseUrlToast'));
    }
    // `t` changes with the language: the warning is not repeated for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, activeTab, isLocalPublicBase]);

  if (!loading && !conn) {
    return (
      <div role="alert" className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <p>{t('loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{t('retry')}</Button>
      </div>
    );
  }

  if (loading || !conn) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  const curlExample = `curl '${conn.restUrl}/your_table?select=*&limit=10' \\
  -H 'apikey: ${conn.anonKey}'`;

  const fetchExample = `const res = await fetch(
  '${conn.restUrl}/your_table?select=*&limit=10',
  {
    headers: {
      'apikey': '${conn.anonKey}',
      'Content-Type': 'application/json',
    },
  }
);
const { data, count } = await res.json();`;

  const insertExample = `curl -X POST '${conn.restUrl}/your_table' \\
  -H 'apikey: <your-secret-key>' \\
  -H 'Content-Type: application/json' \\
  -H 'Prefer: return=representation' \\
  -d '{"name": "example", "value": 42}'`;

  const prismaExample = `// prisma/schema.prisma
datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")
  directUrl = env("DIRECT_URL")
}`;
  const drizzleExample = `// db.ts — postgres-js; the pooler runs in transaction mode, so no prepared statements
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

const client = postgres(process.env.DATABASE_URL!, { prepare: false });
export const db = drizzle(client);`;

  const typeormExample = `// data-source.ts
import { DataSource } from 'typeorm';

export const AppDataSource = new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities: [],
});`;

  const sqlalchemyExample = `# db.py — psycopg2; DATABASE_URL uses the postgresql:// scheme
import os
from sqlalchemy import create_engine

engine = create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)`;

  const publicHostname = getHostnameFromUrl(conn.publicBaseUrl);
  const replacementHost =
    conn.host === 'localhost' || conn.host === '127.0.0.1'
      ? publicHostname
      : null;
  const restBaseUrl = conn.publicBaseUrl;
  const canReveal = !!conn.canRevealSecrets;
  const directShown = verifiedShown && !!conn.directUri;

  /**
   * The credentials, fetched once per page view on demand. Each fetch is recorded in the
   * project's activity log; nothing is stored beyond this component's state.
   */
  async function ensureSecrets(): Promise<ConnectionSecrets | null> {
    if (secrets) return secrets;
    if (!canReveal) {
      toast.error(t('cannotReveal'));
      return null;
    }
    try {
      const fresh = await api.projects.revealSecrets(projectId);
      setSecrets(fresh);
      return fresh;
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('revealFailed') }));
      return null;
    }
  }

  const SERVICE_KEY_PLACEHOLDER = '<your-secret-key>';
  const DB_PASSWORD_PLACEHOLDER = '[YOUR-PASSWORD]';

  /** The env variables; real values only when `values` holds revealed credentials. */
  function buildFrameworkVars(values: ConnectionSecrets | null): Record<string, string> {
    const pooled = rewriteLocalhostInPgUri(values?.poolerUri ?? conn!.poolerUri, replacementHost);
    const direct = rewriteLocalhostInPgUri(values?.uri ?? conn!.uri, replacementHost);
    // Only unprefixed variables carry the service key, which Vite (VITE_*) and Expo
    // (EXPO_PUBLIC_*) never put into a browser bundle.
    const serviceKey = values?.serviceKey ?? SERVICE_KEY_PLACEHOLDER;
    const publicPrefix: Record<FrameworkPreset, string> = {
      nextjs: 'NEXT_PUBLIC_BASEFYIO',
      vite: 'VITE_BASEFYIO',
      'react-native': 'EXPO_PUBLIC_BASEFYIO',
      node: 'BASEFYIO',
    };
    const prefix = publicPrefix[framework];
    return {
      [`${prefix}_URL`]: restBaseUrl,
      [`${prefix}_ANON_KEY`]: conn!.anonKey,
      BASEFYIO_SERVICE_ROLE_KEY: serviceKey,
      DATABASE_URL: pooled,
      DIRECT_URL: direct,
      PROJECT_ID: projectId,
    };
  }

  function formatVars(vars: Record<string, string>): string {
    return rawEditorFormat === 'env'
      ? Object.entries(vars)
          .map(([key, value]) => formatDotenvLine(key, value))
          .join('\n')
      : JSON.stringify(vars, null, 2);
  }

  // On screen the credentials are never shown: placeholders stand in for them. Copy fetches
  // the real values (when the role may see them) and puts them on the clipboard only.
  const shownEditorContent = formatVars(buildFrameworkVars(null)).split(DB_PASSWORD_PLACEHOLDER).join('••••••••');

  async function copyEditorContent() {
    const values = canReveal ? await ensureSecrets() : null;
    try {
      await navigator.clipboard.writeText(formatVars(buildFrameworkVars(values)));
    } catch {
      toast.error(t('copyBlocked'));
      return;
    }
    const format = rawEditorFormat.toUpperCase();
    if (!values) {
      toast.success(t('copiedPlaceholders', { format }));
    } else if (!values.serviceKey) {
      toast.success(t('copiedNoServiceKey', { format }));
    } else {
      toast.success(t('copiedValues', { format }));
    }
  }

  // The prompt is pasted into a third-party assistant: it never carries the credentials.
  const promptEnvContent = Object.entries(buildFrameworkVars(null))
    .map(([key, value]) => formatDotenvLine(key, value))
    .join('\n')
    .split(DB_PASSWORD_PLACEHOLDER)
    .join('<db-password>');
  const aiQuickConnectPrompt = buildAiQuickConnectPrompt(
    promptEnvContent,
    framework,
    sameDbEndpoint(conn.uri, conn.poolerUri),
  );

  const passwordValidation =
    nextPassword.length === 0
      ? null
      : passwordSchema.safeParse(nextPassword);

  /** Whether the password was changed; the dialog stays open when it was not. */
  async function handleRotatePassword(useGenerated: boolean): Promise<boolean> {
    const candidate = useGenerated ? undefined : nextPassword;
    if (!useGenerated) {
      const parsed = passwordSchema.safeParse(nextPassword);
      if (!parsed.success) {
        toast.error(t(`password.${(parsed.error.issues[0]?.message as PasswordRule) || 'invalid'}`));
        return false;
      }
    }

    setRotatingPassword(true);
    try {
      const result = await api.projects.rotateDbPassword(projectId, candidate);
      setNextPassword(result.password);
      await refreshConnection();
      toast.success(t('passwordReset'));
      return true;
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('passwordResetFailed') }));
      return false;
    } finally {
      setRotatingPassword(false);
    }
  }

  /** After a change that has succeeded: a failed reload must not be reported as a failed change. */
  async function refreshConnection() {
    // Passwords or keys changed: the old ones must not be copied again. The next Reveal or Copy fetches them.
    setSecrets(null);
    try {
      setConn(await api.projects.connect(projectId));
    } catch {
      toast.warning(t('notRefreshed'));
    }
  }

  async function handleReadonlyRole(action: 'create' | 'rotate' | 'remove') {
    if (action === 'remove') {
      const ok = await confirmDialog({
        title: t('readonly.remove'),
        description: t('readonly.removeDescription'),
        destructive: true,
      });
      if (!ok) return;
    }
    setReadonlyBusy(true);
    try {
      if (action === 'create') await api.projects.createReadonlyRole(projectId);
      else if (action === 'rotate') await api.projects.rotateReadonlyPassword(projectId);
      else await api.projects.dropReadonlyRole(projectId);
      await refreshConnection();
      toast.success(
        action === 'create'
          ? t('readonly.ready')
          : action === 'rotate'
            ? t('readonly.rotated')
            : t('readonly.removed'),
      );
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('readonly.failed') }));
    } finally {
      setReadonlyBusy(false);
    }
  }

  async function handleSaveRolePrefix() {
    const prefix = prefixDraft.trim();
    if (!prefix) return;
    setSavingPrefix(true);
    try {
      setRolePrefix(await api.projects.setRolePrefix(projectId, prefix));
      setPrefixDraft('');
      toast.success(t('prefix.saved', { prefix }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('prefix.saveFailed') }));
    } finally {
      setSavingPrefix(false);
    }
  }

  async function handleCreateExtraRole() {
    if (!extraRoleLabel.trim()) return;
    setCreatingExtraRole(true);
    try {
      const name = extraRoleName.trim();
      await api.projects.createExtraRole(projectId, extraRoleLabel.trim(), extraRoleMemberOf, name || undefined);
      await refreshConnection();
      if (name) api.projects.getRolePrefix(projectId).then(setRolePrefix).catch(() => undefined);
      setShowCreateExtraRole(false);
      setExtraRoleLabel('');
      setExtraRoleName('');
      setExtraRoleMemberOf('none');
      toast.success(t('roles.created'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('roles.createFailed') }));
    } finally {
      setCreatingExtraRole(false);
    }
  }

  async function handleExtraRoleAction(roleId: string, action: 'rotate' | 'remove') {
    if (action === 'remove') {
      const ok = await confirmDialog({
        title: t('roles.removeTitle'),
        description: t('roles.removeDescription'),
        destructive: true,
      });
      if (!ok) return;
    }
    setExtraRoleBusy((prev) => ({ ...prev, [roleId]: true }));
    try {
      if (action === 'rotate') {
        await api.projects.rotateExtraRolePassword(projectId, roleId);
        await refreshConnection();
        toast.success(t('roles.passwordRotated'));
      } else {
        await api.projects.dropExtraRole(projectId, roleId);
        await refreshConnection();
        toast.success(t('roles.removed'));
      }
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('roles.failed') }));
    } finally {
      setExtraRoleBusy((prev) => ({ ...prev, [roleId]: false }));
    }
  }

  async function handleConnectionLimit(value: string) {
    setLimitBusy(true);
    try {
      await api.projects.setDbConnectionLimit(projectId, value === 'default' ? null : Number(value));
      await refreshConnection();
      toast.success(value === 'default' ? t('limit.reset') : t('limit.set', { value }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('limit.failed') }));
    } finally {
      setLimitBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title={t('title')} />
      {project?.databaseType === 'NOSQL' && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground" data-testid="nosql-connection-note">
          {t('nosql')}
        </p>
      )}
      <div className="inline-flex rounded-lg border bg-muted/40 p-1" data-tour="project-connect-tabs">
        <button
          type="button"
          onClick={() => setActiveTab('raw')}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm transition-colors',
            activeTab === 'raw'
              ? 'bg-background text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t('tabs.raw')}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('basefyio')}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm transition-colors',
            activeTab === 'basefyio'
              ? 'bg-background text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t('tabs.details')}
        </button>
      </div>

      {activeTab === 'raw' && (
        <section className="space-y-4 rounded-md border bg-card p-6">
          {verifiedShown && (
            <div
              className="flex flex-col gap-3 rounded-md border border-info-border bg-info-subtle px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              data-testid="raw-verified-pointer"
            >
              <div className="flex min-w-0 gap-3">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-info-text" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{t('raw.pointerTitle')}</p>
                  <p className="text-xs text-muted-foreground">
                    {t.rich('raw.pointer', { code: (c) => <code className="rounded bg-muted px-1 py-0.5">{c}</code> })}{' '}
                    {conn.directUri && conn.verifiedPoolerUri
                      ? t('raw.pointerBoth')
                      : conn.directUri
                        ? t('raw.pointerDirect')
                        : t('raw.pointerPooler')}
                  </p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 border-info-border bg-background"
                onClick={() => {
                  setActiveTab('basefyio');
                  setJumpToVerified((n) => n + 1);
                }}
              >
                {t('raw.open')}
              </Button>
            </div>
          )}
          <div>
            <h2 className="text-lg font-semibold">{t('raw.title')}</h2>
            <p className="text-sm text-muted-foreground">
              {t.rich('raw.intro', { code: (c) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{c}</code> })}
            </p>
            <p className="text-sm text-muted-foreground mt-2">
              {t.rich(sameDbEndpoint(conn.uri, conn.poolerUri) ? 'raw.urlsSamePooler' : 'raw.urlsDirect', {
                code: (c) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{c}</code>,
              })}
            </p>
          </div>
          {isLocalPublicBase && (
            <div className="rounded-md border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning-text">
              {t.rich('raw.localWarning', {
                url: conn.publicBaseUrl,
                code: (c) => <code className="mx-1 rounded bg-warning-subtle px-1 py-0.5">{c}</code>,
              })}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-[220px_1fr]" data-tour="project-connect-framework">
            <Select
              value={framework}
              onValueChange={(value) => setFramework(value as FrameworkPreset)}
            >
              <SelectTrigger aria-label={t('raw.framework')}>
                <SelectValue placeholder={t('raw.selectFramework')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nextjs">Next.js</SelectItem>
                <SelectItem value="vite">Vite</SelectItem>{/* i18n-lint-disable-line -- a name */}
                <SelectItem value="react-native">React Native (Expo)</SelectItem>{/* i18n-lint-disable-line -- a name */}
                <SelectItem value="node">Node.js</SelectItem>
              </SelectContent>
            </Select>
            <div className="inline-flex rounded-md border bg-muted/30 p-1 w-fit">
              <button
                type="button"
                onClick={() => setRawEditorFormat('env')}
                className={cn(
                  'rounded px-3 py-1 text-sm',
                  rawEditorFormat === 'env'
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                ENV{/* i18n-lint-disable-line -- a name */}
              </button>
              <button
                type="button"
                onClick={() => setRawEditorFormat('json')}
                className={cn(
                  'rounded px-3 py-1 text-sm',
                  rawEditorFormat === 'json'
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                JSON
              </button>
            </div>
          </div>

          <div className="rounded-lg border bg-muted/10">
            <div className="flex items-center justify-between border-b px-4 py-2">
              <p className="text-sm font-medium">
                {t('raw.variables', { format: rawEditorFormat.toUpperCase() })}
              </p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void copyEditorContent()}
                data-tour="project-connect-copy"
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {t('raw.copyFormat', { format: rawEditorFormat.toUpperCase() })}
              </Button>
            </div>
            <pre tabIndex={0} aria-label={t('codeSample')} className="max-h-[420px] overflow-auto px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <code className="whitespace-pre text-sm text-success-text">
                {shownEditorContent}
              </code>
            </pre>
          </div>

          <div className="rounded-lg border border-info-border bg-info-subtle/50" data-tour="project-connect-ai-prompt">
            <div className="flex flex-col gap-1 border-b border-info-border px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div className="flex gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-info-subtle">
                  <Sparkles className="h-4 w-4 text-info-text" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-info-text">
                    {t('raw.aiTitle')}
                  </h3>
                  <p className="mt-0.5 text-xs text-info-text">
                    {t('raw.aiText')}
                  </p>
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0 border-info-border bg-background hover:bg-info-subtle"
                onClick={() => void copyText(aiQuickConnectPrompt, t('promptCopied'))}
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {t('raw.copyPrompt')}
              </Button>
            </div>
            <div className="relative">
              <pre tabIndex={0} aria-label={t('codeSample')} className="max-h-[min(320px,45vh)] overflow-auto px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <code className="font-mono whitespace-pre-wrap break-words">
                  {aiQuickConnectPrompt}
                </code>
              </pre>
            </div>
            <p className="border-t border-info-border px-4 py-2 text-xs text-info-text">
              {t('raw.aiNote')}
            </p>
          </div>
        </section>
      )}

      {activeTab === 'basefyio' && (
      <>
      {/* External Database Access */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold" data-tour="project-connect-database">
          <Database className="h-5 w-5" />
          {t('external.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('external.intro')}
        </p>
        <div className="rounded-md border border-info-border bg-info-subtle px-4 py-3 text-sm">
          <p className="font-medium text-foreground">{t('external.quickConnect')}</p>
          <ul className="mt-1.5 list-inside list-disc text-muted-foreground space-y-1">
            <li>{t.rich('external.pgadmin', { strong: (c) => <strong>{c}</strong> })}</li>
            <li>{t.rich('external.dbeaver', { strong: (c) => <strong>{c}</strong> })}</li>
            <li>{t.rich('external.terminal', { uri: maskUri(conn.poolerUri), strong: (c) => <strong>{c}</strong>, code: (c) => <code className="break-all rounded bg-info-subtle px-1 text-xs">{c}</code> })}</li>
          </ul>
        </div>
      </section>

      {verifiedShown && tlsStatus ? (
        <VerifiedConnection
          conn={conn}
          status={tlsStatus}
          secrets={secrets}
          canReveal={canReveal}
          ensureSecrets={ensureSecrets}
        />
      ) : null}

      {/* Connection Details */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Layers className="h-5 w-5" />
          {t('details.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('details.intro')}
        </p>
        <SecretCopyBlock
          label={t('details.poolerUri')}
          value={secrets ? rewriteLocalhostInPgUri(secrets.poolerUri, replacementHost) : null}
          masked={maskUri(conn.poolerUri)}
          icon={Link2}
          canReveal={canReveal}
          onReveal={async () => {
            const v = await ensureSecrets();
            return v ? rewriteLocalhostInPgUri(v.poolerUri, replacementHost) : null;
          }}
        />
        <div className="basefyio-grid-row-hover grid gap-3 sm:grid-cols-2">
          <CopyBlock
            label={t('details.poolerHost')}
            value={conn.poolerHost}
            icon={Database}
          />
          <CopyBlock
            label={t('details.poolerPort')}
            value={String(conn.poolerPort)}
            icon={Database}
          />
          <CopyBlock label={t('details.database')} value={conn.database} icon={Database} />
          <CopyBlock label={t('details.user')} value={conn.user} icon={Database} />
          <SecretCopyBlock
            label={t('details.password')}
            value={secrets?.password}
            masked={MASK}
            icon={Key}
            canReveal={canReveal}
            onReveal={async () => (await ensureSecrets())?.password ?? null}
          />
          <CopyBlock label={t('details.projectId')} value={projectId} icon={Database} />
        </div>
        {!canReveal && (
          <p className="text-xs text-muted-foreground">
            {t('details.passwordHidden')}
          </p>
        )}
        {conn.canResetDbPassword && (
          <Button
            variant="outline"
            onClick={() => { setNextPassword(''); setShowPasswordModal(true); }}
            className="gap-2"
          >
            <RefreshCw className="h-4 w-4" />
            {t('details.resetButton')}
          </Button>
        )}

        <Dialog open={showPasswordModal} onOpenChange={setShowPasswordModal}>
          <DialogContent aria-describedby={undefined} className="max-w-md">
            <DialogTitle>{t('details.resetTitle')}</DialogTitle>
            <p className="text-sm text-muted-foreground">
              {t('details.resetText')}
            </p>
            <div className="space-y-4 pt-2">
              <div className="flex flex-wrap gap-2">
                <Input
                  type="text"
                  placeholder={t('details.newPasswordPlaceholder')}
                  value={nextPassword}
                  onChange={(e) => setNextPassword(e.target.value)}
                  aria-label={t('details.newPasswordLabel')}
                  className="min-w-0 flex-[1_1_12rem] font-mono"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setNextPassword(strongPassword(24, '-_.~'))}
                  disabled={rotatingPassword}
                >
                  {t('details.generate')}
                </Button>
              </div>
              {passwordValidation && !passwordValidation.success && (
                <p className="text-xs text-danger-text">
                  {t(`password.${passwordValidation.error.issues[0]?.message as PasswordRule}`)}
                </p>
              )}
              <ul className="list-disc list-inside text-xs text-muted-foreground space-y-1">
                <li>{t('details.rules.length')}</li>
                <li>{t('details.rules.case')}</li>
                <li>{t('details.rules.mix')}</li>
                <li>{t('details.rules.spaces')}</li>
              </ul>
              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  onClick={async () => {
                    if (await handleRotatePassword(false)) setShowPasswordModal(false);
                  }}
                  disabled={rotatingPassword || nextPassword.length === 0}
                  className="flex-auto"
                >
                  {rotatingPassword ? t('details.resetting') : t('details.reset')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={async () => {
                    if (await handleRotatePassword(true)) setShowPasswordModal(false);
                  }}
                  disabled={rotatingPassword}
                  className="flex-auto"
                >
                  {rotatingPassword ? t('details.resetting') : t('details.auto')}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
        <CodeExample label="Prisma" language="prisma" code={prismaExample} />{/* i18n-lint-disable-line -- a name */}
        <CodeExample label="Drizzle" language="typescript" code={drizzleExample} />{/* i18n-lint-disable-line -- a name */}
        <CodeExample label="TypeORM" language="typescript" code={typeormExample} />{/* i18n-lint-disable-line -- a name */}
        <CodeExample label="SQLAlchemy" language="python" code={sqlalchemyExample} />{/* i18n-lint-disable-line -- a name */}
      </section>

      {/* Read-only access */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Shield className="h-5 w-5" />
          {t('readonly.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t.rich('readonly.intro', {
            user: conn.readonly?.user ?? `${conn.user}_readonly`,
            code: (c) => <code className="rounded bg-muted px-1">{c}</code>,
          })}
        </p>
        {conn.readonly ? (
          <>
            <SecretCopyBlock
              label={t('readonly.poolerUri')}
              value={secrets?.readonly?.poolerUri}
              masked={maskUri(conn.readonly.poolerUri)}
              icon={Link2}
              canReveal={canReveal}
              onReveal={async () => (await ensureSecrets())?.readonly?.poolerUri ?? null}
            />
            {verifiedShown && (
              <RoleVerifiedUris
                readonly
                uris={{ pooler: conn.readonly.verifiedPoolerUri, direct: conn.readonly.directUri }}
                revealed={secrets?.readonly ? { pooler: secrets.readonly.verifiedPoolerUri, direct: secrets.readonly.directUri } : undefined}
                canReveal={canReveal}
                onReveal={async (kind) => {
                  const r = (await ensureSecrets())?.readonly;
                  return (kind === 'direct' ? r?.directUri : r?.verifiedPoolerUri) ?? null;
                }}
              />
            )}
            <div className="basefyio-grid-row-hover grid gap-3 sm:grid-cols-2">
              <CopyBlock label={t('readonly.user')} value={conn.readonly.user} icon={Database} />
              <SecretCopyBlock
                label={t('readonly.password')}
                value={secrets?.readonly?.password}
                masked={MASK}
                icon={Key}
                canReveal={canReveal}
                onReveal={async () => (await ensureSecrets())?.readonly?.password ?? null}
              />
            </div>
            {conn.canResetDbPassword && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="gap-2" disabled={readonlyBusy} onClick={() => handleReadonlyRole('rotate')}>
                  <RefreshCw className="h-4 w-4" />
                  {t('readonly.rotate')}
                </Button>
                <Button variant="outline" disabled={readonlyBusy} onClick={() => handleReadonlyRole('create')}>
                  {t('readonly.repair')}
                </Button>
                <Button variant="ghost" className="text-destructive" disabled={readonlyBusy} onClick={() => handleReadonlyRole('remove')}>
                  {t('readonly.remove')}
                </Button>
              </div>
            )}
          </>
        ) : conn.canResetDbPassword ? (
          <Button variant="outline" className="gap-2" disabled={readonlyBusy} onClick={() => handleReadonlyRole('create')}>
            <Shield className="h-4 w-4" />
            {readonlyBusy ? t('readonly.creating') : t('readonly.create')}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('readonly.notSetUp')}
          </p>
        )}
      </section>

      {/* Extra database users */}
      {conn.canResetDbPassword && (
        <section id="database-roles" className="space-y-3 scroll-mt-20">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Users className="h-5 w-5" />
            {t('roles.title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t.rich('roles.intro', { code: (c) => <code className="rounded bg-muted px-1">{c}</code> })}
          </p>

          <div className="flex flex-wrap items-end gap-2">
            {rolePrefix?.prefix ? (
              <p className="text-sm text-muted-foreground">
                {t.rich('prefix.current', {
                  prefix: rolePrefix.prefix,
                  example: `${rolePrefix.prefix}_${t('roles.namePart')}`,
                  locked: rolePrefix.locked ? 'yes' : 'no',
                  code: (c) => <code className="rounded bg-muted px-1">{c}</code>,
                })}
              </p>
            ) : null}
            {!rolePrefix?.locked && (
              <>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground" htmlFor="db-role-prefix">
                    {rolePrefix?.prefix ? t('prefix.change') : t('prefix.label')}
                  </label>
                  <Input
                    id="db-role-prefix"
                    placeholder={t('prefix.placeholder')}
                    value={prefixDraft}
                    onChange={(e) => setPrefixDraft(e.target.value)}
                    maxLength={20}
                    className="w-48"
                  />
                </div>
                <Button variant="outline" disabled={savingPrefix || !prefixDraft.trim()} onClick={() => void handleSaveRolePrefix()}>
                  {savingPrefix ? t('prefix.saving') : t('prefix.set')}
                </Button>
              </>
            )}
          </div>

          {(conn.extraRoles ?? []).map((role) => (
            <div key={role.id} className="rounded-lg border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <p className="font-medium text-sm">{role.label}</p>
                  <p className="text-xs text-muted-foreground font-mono">{role.user}</p>
                </div>
                {role.memberOf !== 'none' && (
                  <span className="rounded-xs border bg-muted px-2 py-0.5 text-xs font-mono">
                    {role.memberOf}
                  </span>
                )}
              </div>
              <SecretCopyBlock
                label={t('roles.poolerUri')}
                value={secrets?.extraRoles.find((r) => r.id === role.id)?.poolerUri}
                masked={maskUri(role.poolerUri)}
                icon={Link2}
                canReveal={canReveal}
                onReveal={async () =>
                  (await ensureSecrets())?.extraRoles.find((r) => r.id === role.id)?.poolerUri ?? null
                }
              />
              {verifiedShown && (
                <RoleVerifiedUris
                  uris={{ pooler: role.verifiedPoolerUri, direct: role.directUri }}
                  revealed={(() => {
                    const r = secrets?.extraRoles.find((x) => x.id === role.id);
                    return r ? { pooler: r.verifiedPoolerUri, direct: r.directUri } : undefined;
                  })()}
                  canReveal={canReveal}
                  onReveal={async (kind) => {
                    const r = (await ensureSecrets())?.extraRoles.find((x) => x.id === role.id);
                    return (kind === 'direct' ? r?.directUri : r?.verifiedPoolerUri) ?? null;
                  }}
                />
              )}
              <div className="basefyio-grid-row-hover grid gap-3 sm:grid-cols-2">
                <CopyBlock label={t('roles.user')} value={role.user} icon={Database} />
                <SecretCopyBlock
                  label={t('roles.password')}
                  value={secrets?.extraRoles.find((r) => r.id === role.id)?.password}
                  masked={MASK}
                  icon={Key}
                  canReveal={canReveal}
                  onReveal={async () =>
                    (await ensureSecrets())?.extraRoles.find((r) => r.id === role.id)?.password ?? null
                  }
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="gap-2"
                  disabled={extraRoleBusy[role.id]}
                  onClick={() => void handleExtraRoleAction(role.id, 'rotate')}
                >
                  <RefreshCw className="h-4 w-4" />
                  {t('roles.rotate')}
                </Button>
                <Button
                  variant="ghost"
                  className="text-destructive"
                  disabled={extraRoleBusy[role.id]}
                  onClick={() => void handleExtraRoleAction(role.id, 'remove')}
                >
                  {t('roles.remove')}
                </Button>
              </div>
            </div>
          ))}

          {showCreateExtraRole ? (
            <div className="rounded-lg border bg-card p-4 space-y-3">
              <p className="text-sm font-medium">{t('roles.newTitle')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground" htmlFor="extra-role-label">{t('roles.label')}</label>
                  <Input
                    id="extra-role-label"
                    placeholder={t('roles.labelPlaceholder')}
                    value={extraRoleLabel}
                    onChange={(e) => setExtraRoleLabel(e.target.value)}
                    maxLength={80}
                  />
                </div>
                {rolePrefix?.prefix ? (
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground" htmlFor="extra-role-name">
                      {t('roles.name', { role: `${rolePrefix.prefix}_${extraRoleName.trim() || t('roles.namePart')}` })}
                    </label>
                    <Input
                      id="extra-role-name"
                      placeholder={t('roles.namePlaceholder')}
                      value={extraRoleName}
                      onChange={(e) => {
                        setExtraRoleName(e.target.value);
                        // A named role joins only this project's group roles.
                        if (e.target.value.trim()) setExtraRoleMemberOf('none');
                      }}
                      maxLength={31}
                    />
                  </div>
                ) : null}
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground" htmlFor="extra-role-member-of">{t('roles.memberOf')}</label>
                  <Select value={extraRoleMemberOf} onValueChange={setExtraRoleMemberOf}>
                    <SelectTrigger id="extra-role-member-of" aria-label={t('roles.memberOf')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('roles.none')}</SelectItem>
                      {!extraRoleName.trim() && (
                        <>
                          <SelectItem value="anon">{t('roles.anon')}</SelectItem>
                          <SelectItem value="authenticated">{t('roles.authenticated')}</SelectItem>
                          <SelectItem value="service_role">{t('roles.serviceRole')}</SelectItem>
                        </>
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  disabled={creatingExtraRole || !extraRoleLabel.trim()}
                  onClick={() => void handleCreateExtraRole()}
                >
                  {creatingExtraRole ? t('roles.creating') : t('roles.create')}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => { setShowCreateExtraRole(false); setExtraRoleLabel(''); setExtraRoleName(''); setExtraRoleMemberOf('none'); }}
                >
                  {t('roles.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              className="gap-2"
              disabled={(conn.extraRoles?.length ?? 0) >= 10}
              onClick={() => setShowCreateExtraRole(true)}
            >
              <UserPlus className="h-4 w-4" />
              {t('roles.add')}
            </Button>
          )}
        </section>
      )}

      {/* Pooler connection limit */}
      {conn.pooler && (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Layers className="h-5 w-5" />
            {t('limit.title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {conn.pooler.effective === null
              ? t('limit.none', { ceiling: String(conn.pooler.planCeiling) })
              : t('limit.current', {
                  effective: String(conn.pooler.effective),
                  source: conn.pooler.source,
                  ceiling: String(conn.pooler.planCeiling),
                })}
          </p>
          {conn.canResetDbPassword && (
            <Select
              value={
                conn.pooler.source === 'project' && conn.pooler.effective !== null
                  ? String(conn.pooler.effective)
                  : 'default'
              }
              onValueChange={(v) => void handleConnectionLimit(v)}
              disabled={limitBusy}
            >
              <SelectTrigger aria-label={t('limit.label')} className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t('limit.planDefault')}</SelectItem>
                {[5, 10, 20, 50, 100].map((n) => (
                  <SelectItem key={n} value={String(n)} disabled={n > conn.pooler!.planCeiling}>
                    {t(n > conn.pooler!.planCeiling ? 'limit.optionUpgrade' : 'limit.option', { count: String(n) })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </section>
      )}

      {/* REST API */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold" data-tour="project-connect-rest">
          <Globe className="h-5 w-5" />
          {t('rest.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t.rich('rest.intro', { code: (c) => <code className="rounded bg-muted px-1">{c}</code> })}
        </p>
        <CopyBlock label={t('rest.url')} value={conn.restUrl} icon={Globe} />

        <div className="space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Terminal className="h-4 w-4 text-muted-foreground" />
            {t('rest.examples')}
          </h3>
          <CodeExample label={t('rest.selectCurl')} language="bash" code={curlExample} />
          <CodeExample
            label={t('rest.selectJs')}
            language="javascript"
            code={fetchExample}
          />
          <CodeExample
            label={t('rest.insertCurl')}
            language="bash"
            code={insertExample}
          />
        </div>

        <div className="rounded-md border border-warning-border bg-warning-subtle px-4 py-3 text-sm">
          <p className="font-medium text-warning-text">
            {t('rest.filters')}
          </p>
          <ul className="mt-1.5 list-inside list-disc text-warning-text space-y-1">
            <li>
              <code className="text-xs">?id=eq.5</code> -- {t('rest.equality')}
            </li>
            <li>
              <code className="text-xs">?name=ilike.*john*</code> -- {t('rest.search')}
            </li>
            <li>
              <code className="text-xs">?age=gt.18&age=lt.65</code> -- {t('rest.range')}
            </li>
            <li>
              <code className="text-xs">?status=in.(active,pending)</code> -- {t('rest.inList')}
            </li>
            <li>
              <code className="text-xs">?order=created_at.desc&limit=20</code> -- {t('rest.paginate')}
            </li>
          </ul>
        </div>

        <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm" data-testid="rest-dialect-note">
          <p className="font-medium">{t('rest.responseTitle')}</p>
          <p className="mt-1 text-muted-foreground">
            {t.rich('rest.response', { shape: '{ data, count }', code: (c) => <code className="text-xs">{c}</code> })}
          </p>
        </div>
      </section>

      {/* Authentication */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Shield className="h-5 w-5" />
          {t('auth.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('auth.intro')}
        </p>
        <button
          type="button"
          onClick={() => setShowKeycloakDetails((open) => !open)}
          className="flex w-full items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2.5 text-left text-sm font-medium transition-colors hover:bg-muted/50"
          aria-expanded={showKeycloakDetails}
        >
          <span className="min-w-0">
            {t.rich('auth.realmToggle', { optional: (c) => <span className="font-normal text-muted-foreground">{c}</span> })}
          </span>
          {showKeycloakDetails ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
        </button>
        {showKeycloakDetails ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {t('auth.realmText')}
            </p>
            <CopyBlock
              label={t('auth.realm')}
              value={conn.keycloakRealm}
              icon={Shield}
            />
            <CopyBlock
              label={t('auth.url')}
              value={conn.keycloakUrl}
              icon={Link2}
            />
          </div>
        ) : null}
      </section>

      {/* API Keys */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold" data-tour="project-connect-api-keys">
          <Key className="h-5 w-5" />
          {t('keys.title')}
        </h2>
        <ApiKeysPanel
          projectId={projectId}
          // A rotated key changes the .env block and the snippets above: load them again.
          onKeysChanged={() => void refreshConnection()}
        />
        <div className="rounded-md border border-danger-border bg-danger-subtle px-4 py-3 text-sm">
          <p className="font-medium text-danger-text">
            {t('keys.secretTitle')}
          </p>
          <p className="mt-1 text-danger-text">
            {t('keys.secretText')}
          </p>
        </div>
      </section>

      {/* Direct connection: only shown when it really is a different endpoint from the pooler */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-muted-foreground">
          <Database className="h-5 w-5" />
          {conn.uri !== conn.poolerUri ? t('direct.titleDirect') : t('direct.titleSession')}
        </h2>
        {conn.uri !== conn.poolerUri ? (
          <>
            <p className="text-sm text-muted-foreground">
              {t('direct.text')}
            </p>
            <CopyBlock label={t('direct.uri')} value={conn.uri} icon={Link2} />
          </>
        ) : (
          directShown ? (
            <p className="text-sm text-muted-foreground" data-testid="session-features-direct">
              {t('direct.sessionDirect')}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('direct.sessionNone')}
            </p>
          )
        )}
      </section>
      </>
      )}
    </div>
  );
}
