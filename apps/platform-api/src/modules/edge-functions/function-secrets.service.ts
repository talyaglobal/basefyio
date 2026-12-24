import { BadRequestException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { encryptRequired, isEncryptionEnabled, keyedDigest } from '../../common/crypto/field-crypto';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { FunctionEnvStampService } from './function-env-stamp.service';
import { recordFunctionsActivity } from './functions-audit';
import {
  MAX_SECRETS_PER_PROJECT,
  MAX_SECRET_VALUE_BYTES,
  RESERVED_SECRET_NAMES,
  RESERVED_SECRET_PREFIXES,
  SECRET_NAME_RE,
} from './edge-functions.constants';
import { coded } from '../../common/errors/coded';

/** What any route says about a secret. There is deliberately no field for the value. */
export interface FunctionSecretView {
  name: string;
  digest: string;
  createdAt: Date;
  updatedAt: Date;
}

export const SECRETS_ENCRYPTION_UNAVAILABLE_CODE = 'FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE';

export function validateSecretName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!SECRET_NAME_RE.test(name)) {
    throw new BadRequestException(
      coded('FUNCTION_SECRET_NAME_INVALID', 'A secret name must be 1 to 64 characters: upper-case letters, digits and "_", not starting with a digit.'),
    );
  }
  const reserved = RESERVED_SECRET_PREFIXES.find((p) => name.startsWith(p));
  if (reserved) throw new BadRequestException(coded('FUNCTION_SECRET_PREFIX_RESERVED', `Names starting with ${reserved} are reserved for the platform.`, { prefix: reserved }));
  if (RESERVED_SECRET_NAMES.has(name)) throw new BadRequestException(coded('FUNCTION_SECRET_NAME_RESERVED', `${name} is reserved for the platform.`, { name }));
  return name;
}

/** Accepts `{ secrets: [{ name, value }] }` or `{ secrets: { NAME: value } }`. */
export function parseSecretEntries(body: unknown): Array<{ name: string; value: string }> {
  const raw = (body as { secrets?: unknown } | null)?.secrets;
  let pairs: Array<[unknown, unknown]>;
  if (Array.isArray(raw)) pairs = raw.map((e) => [(e as any)?.name, (e as any)?.value]);
  else if (raw && typeof raw === 'object') pairs = Object.entries(raw as Record<string, unknown>);
  else throw new BadRequestException('Send { "secrets": [{ "name": "...", "value": "..." }] }.');
  if (pairs.length === 0) throw new BadRequestException(coded('FUNCTION_SECRETS_EMPTY', 'No secrets were sent.'));
  if (pairs.length > MAX_SECRETS_PER_PROJECT) {
    throw new BadRequestException(coded('FUNCTION_SECRETS_TOO_MANY_AT_ONCE', `At most ${MAX_SECRETS_PER_PROJECT} secrets can be sent at once.`, { max: MAX_SECRETS_PER_PROJECT }));
  }
  const seen = new Set<string>();
  return pairs.map(([n, v]) => {
    const name = validateSecretName(n);
    if (seen.has(name)) throw new BadRequestException(coded('FUNCTION_SECRET_DUPLICATE', `${name} is listed twice.`, { name }));
    seen.add(name);
    // The value is never echoed in an error message.
    if (typeof v !== 'string') throw new BadRequestException(`The value of ${name} must be a string.`);
    if (Buffer.byteLength(v, 'utf8') > MAX_SECRET_VALUE_BYTES) {
      throw new BadRequestException(coded('FUNCTION_SECRET_TOO_LARGE', `The value of ${name} is larger than ${MAX_SECRET_VALUE_BYTES} bytes.`, { name, max: MAX_SECRET_VALUE_BYTES }));
    }
    return { name, value: v };
  });
}

/**
 * Secrets a project's functions read from their environment (plan 3.5). Encryption is mandatory:
 * without DB_CRED_ENC_KEY a write is refused rather than stored in clear. The value leaves this service
 * only towards the runtime (Stage 2); no route, response, error or log line carries it.
 */
@Injectable()
export class FunctionSecretsService {
  private readonly logger = new Logger(FunctionSecretsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    @Optional() private readonly envStamp?: FunctionEnvStampService,
  ) {}

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private static view(row: { name: string; digest: string; createdAt: Date; updatedAt: Date }): FunctionSecretView {
    return { name: row.name, digest: row.digest, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  async list(projectId: string, userId: string | undefined): Promise<FunctionSecretView[]> {
    await this.open(projectId, userId, false);
    const rows = await this.prisma.projectFunctionSecret.findMany({
      where: { projectId },
      orderBy: { name: 'asc' },
      select: { name: true, digest: true, createdAt: true, updatedAt: true },
    });
    return rows.map(FunctionSecretsService.view);
  }

  /** Create or replace secrets in one transaction; answers with the names and digests, never the values. */
  async upsert(
    projectId: string,
    body: unknown,
    userId: string | undefined,
    via: 'session' | 'token' = 'session',
  ): Promise<FunctionSecretView[]> {
    await this.open(projectId, userId, true);
    const entries = parseSecretEntries(body);
    if (!isEncryptionEnabled()) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: SECRETS_ENCRYPTION_UNAVAILABLE_CODE,
        message: 'This server has no encryption key for secrets (DB_CRED_ENC_KEY), so secrets cannot be stored.',
        details: { secret: 'environment' },
      });
    }

    const existing = await this.prisma.projectFunctionSecret.findMany({ where: { projectId }, select: { name: true } });
    const names = new Set(existing.map((e) => e.name));
    for (const e of entries) names.add(e.name);
    if (names.size > MAX_SECRETS_PER_PROJECT) {
      throw new BadRequestException(coded('FUNCTION_SECRETS_LIMIT', `A project can have at most ${MAX_SECRETS_PER_PROJECT} function secrets.`, { max: MAX_SECRETS_PER_PROJECT }));
    }

    const rows = entries.map((e) => ({
      name: e.name,
      valueEnc: encryptRequired(e.value),
      digest: keyedDigest(`${projectId}:${e.name}`, e.value) as string,
    }));
    await this.prisma.$transaction(
      rows.map((r) =>
        this.prisma.projectFunctionSecret.upsert({
          where: { projectId_name: { projectId, name: r.name } },
          create: { projectId, name: r.name, valueEnc: r.valueEnc, digest: r.digest, createdBy: userId ?? null, updatedBy: userId ?? null },
          update: { valueEnc: r.valueEnc, digest: r.digest, updatedBy: userId ?? null },
        }),
      ),
    );
    // Every API replica sees the change on its next call (E3).
    await this.envStamp?.bump(projectId);
    await this.audit(userId, via, 'function_secrets.set', projectId, rows.map((r) => r.name));
    return this.list(projectId, userId);
  }

  async remove(
    projectId: string,
    rawName: string,
    userId: string | undefined,
    via: 'session' | 'token' = 'session',
  ): Promise<{ deleted: true }> {
    await this.open(projectId, userId, true);
    const name = validateSecretName(rawName);
    const result = await this.prisma.projectFunctionSecret.deleteMany({ where: { projectId, name } });
    if (result.count === 0) throw new NotFoundException(coded('FUNCTION_SECRET_NOT_FOUND', 'Secret not found'));
    await this.envStamp?.bump(projectId);
    await this.audit(userId, via, 'function_secrets.unset', projectId, [name]);
    return { deleted: true };
  }

  /** Names only, never values. */
  private async audit(userId: string | undefined, via: string, action: string, projectId: string, names: string[]): Promise<void> {
    if (!userId) return;
    await recordFunctionsActivity(this.prisma, this.logger, {
      userId,
      kind: action === 'function_secrets.set' ? 'functions.secret_set' : 'functions.secret_unset',
      title: action === 'function_secrets.set' ? 'Function secret set' : 'Function secret removed',
      projectId,
      metadata: { names, via },
    });
    await this.prisma.auditLog
      .create({
        data: {
          traceId: randomUUID(),
          actorUserId: userId,
          actorRole: via === 'session' ? 'TEAM_MEMBER' : 'API_TOKEN',
          action,
          resourceType: 'project_function_secret',
          resourceId: projectId,
          severity: 'MEDIUM',
          success: true,
          metadataJson: { names, via },
        },
      })
      .catch((e: any) => this.logger.warn(`Function secret audit row not written: ${e?.message ?? e}`));
  }
}
