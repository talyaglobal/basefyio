import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  decryptField,
  encryptField,
  isEncrypted,
  isEncryptionEnabled,
} from '../common/crypto/field-crypto';
import { confineToTokenTeam } from '../common/request-context/token-context';
import { isMigrationWorkerProcess } from '../modules/source-migration/worker/migration-worker-mode';

const WRITE_ACTIONS = new Set([
  'create',
  'update',
  'upsert',
  'updateMany',
  'createMany',
]);

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    this.installCredentialCrypto();
    // A team-restricted platform API token only ever sees its own team (no-op otherwise).
    this.$use(confineToTokenTeam);
    await this.$connect();
    // The migration worker runs none of the api's boot sweeps.
    if (isMigrationWorkerProcess()) return;
    // Encrypt any existing plaintext project passwords (no-op without a key).
    this.backfillProjectCredentials().catch((e) =>
      this.logger.warn(`Project credential backfill skipped: ${e?.message ?? e}`),
    );
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  /**
   * Transparently encrypt Project.dbPassword on write and decrypt on read, so
   * the value is stored encrypted at rest while every existing reader keeps
   * receiving plaintext. No-op unless DB_CRED_ENC_KEY is set; plaintext (not yet
   * migrated) values pass through both ways, so the rollout cannot break reads.
   */
  private installCredentialCrypto() {
    this.$use(async (params, next) => {
      if (params.action && WRITE_ACTIONS.has(params.action)) {
        const a: any = params.args ?? {};
        if (params.model === 'Project') {
          if (a.data) encryptDbPassword(a.data);
          if (a.create) encryptDbPassword(a.create); // upsert
          if (a.update) encryptDbPassword(a.update); // upsert
        }
        if (params.model === 'ProjectExtraRole') {
          if (a.data) encryptExtraRolePassword(a.data);
          if (a.create) encryptExtraRolePassword(a.create);
          if (a.update) encryptExtraRolePassword(a.update);
        }
      }
      const result = await next(params);
      if (params.model === 'Project') {
        decryptResult(result, PROJECT_CREDENTIAL_FIELDS);
        decryptResult(result, PROJECT_TOKEN_FIELDS, true);
      }
      if (params.model === 'ProjectExtraRole') decryptResult(result, EXTRA_ROLE_FIELDS);
      if (params.model === 'Team') decryptResult(result, TEAM_TOKEN_FIELDS, true);
      if (params.model === 'ProjectAuthConfig') decryptResult(result, AUTH_CONFIG_SECRET_FIELDS, true);
      // The project export reads the settings through the project.
      if (params.model === 'Project') {
        for (const r of Array.isArray(result) ? result : [result]) decryptOne(r?.authConfig, AUTH_CONFIG_SECRET_FIELDS, true);
      }
      return result;
    });
  }

  private async backfillProjectCredentials() {
    if (!isEncryptionEnabled()) return;
    // Filter on the STORED value (runs before decryption) to find plaintext rows.
    const rows = await this.project.findMany({
      where: { NOT: { dbPassword: { startsWith: 'enc:v1:' } } },
      select: { id: true, dbPassword: true },
    });
    if (rows.length === 0) return;
    let migrated = 0;
    for (const row of rows) {
      // row.dbPassword is plaintext here. Re-saving runs it through the write
      // hook, which encrypts it.
      await this.project.update({
        where: { id: row.id },
        data: { dbPassword: row.dbPassword },
      });
      migrated++;
    }
    this.logger.log(`Encrypted ${migrated} project DB credential(s) at rest.`);
  }
}

const PROJECT_CREDENTIAL_FIELDS = ['dbPassword', 'dbReadonlyPassword'] as const;
const EXTRA_ROLE_FIELDS = ['password'] as const;
/**
 * Integration tokens are read in either form; the write side follows in a later release, once every running and
 * rollback version reads both. The Buildfyio tokens are handled by their own service.
 */
const PROJECT_TOKEN_FIELDS = ['githubToken', 'vercelToken'] as const;
const TEAM_TOKEN_FIELDS = ['githubOAuthToken', 'vercelOAuthToken'] as const;
/** Mail and sign-in provider secrets of a project, read in either form like the tokens above. captchaSecretKey has its own service. */
export const AUTH_CONFIG_SECRET_FIELDS = [
  'smtpPass',
  'resendApiKey',
  'tsmartsendApiKey',
  'sendgridApiKey',
  'sesAccessKey',
  'sesSecretKey',
  'googleClientSecret',
  'githubClientSecret',
  'microsoftClientSecret',
  'appleClientSecret',
  'gitlabClientSecret',
  'linkedinClientSecret',
  'facebookClientSecret',
  'twitterClientSecret',
] as const;

function encryptDbPassword(obj: any) {
  if (!obj) return;
  for (const field of PROJECT_CREDENTIAL_FIELDS) {
    if (typeof obj[field] === 'string' && !isEncrypted(obj[field])) {
      obj[field] = encryptField(obj[field]);
    }
  }
}

function encryptExtraRolePassword(obj: any) {
  if (!obj) return;
  for (const field of EXTRA_ROLE_FIELDS) {
    if (typeof obj[field] === 'string' && !isEncrypted(obj[field])) {
      obj[field] = encryptField(obj[field]);
    }
  }
}

/**
 * `customerValue`: the customer typed it, so it may start with the marker without being ciphertext. Such a value is
 * returned as it is; throwing would fail every query that returns the row, listings of other projects included.
 */
function decryptResult(result: any, fields: readonly string[], customerValue = false) {
  if (!result) return;
  if (Array.isArray(result)) {
    for (const r of result) decryptOne(r, fields, customerValue);
  } else {
    decryptOne(result, fields, customerValue);
  }
}

function decryptOne(r: any, fields: readonly string[], customerValue = false) {
  if (!r) return;
  for (const field of fields) {
    if (typeof r[field] !== 'string' || !isEncrypted(r[field])) continue;
    try {
      r[field] = decryptField(r[field]);
    } catch (e) {
      if (!customerValue) throw e;
    }
  }
}
