import {
  Injectable,
  Logger,
  BadRequestException,
  BadGatewayException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import axios from 'axios';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { coded, type CodedError } from '../../common/errors/coded';
import { quickbooksErrorCode } from '../../common/text-codes/console-texts';
import { codeBeside } from '../../common/text-codes/screen-text-codes';

const SCOPE = 'com.intuit.quickbooks.accounting';
const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
const MINOR_VERSION = '70';
const STATE_PREFIX = 'qb_oauth_state';
const ROW_ID = 'singleton';
/** A call that never answers must end: the sale is then logged as failed and can be retried. */
const REQUEST_TIMEOUT_MS = 30_000;
const RETRY_LOCK_PREFIX = 'qb_retry_invoice';
const RETRY_LOCK_TTL_SECONDS = 300;

export type QbFailReason =
  | 'not_connected'
  | 'token_refresh_failed'
  | 'invoice_not_found'
  | 'invoice_unpaid'
  | 'no_receipt_id'
  | 'lookup_failed';

/** A sync failure with a stable reason; its message is what the dashboard shows. */
export class QbSyncError extends Error {
  constructor(
    readonly reason: QbFailReason,
    message: string,
    readonly tid?: string,
  ) {
    super(message);
  }
}

/** The refusal of a retry that failed: the message the sync log keeps, with its code. */
function quickbooksRefusal(error: string): CodedError | string {
  const known = quickbooksErrorCode(error);
  return known ? coded(known.code, error, known.params) : error;
}

type QbToken = { accessToken: string; realmId: string };

/**
 * A quoted literal for the QuickBooks query language. The backslash is escaped first: a company
 * name ending in one would otherwise close the string early and turn the rest into query text,
 * and the receipt could land on another customer.
 */
export function qbLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

@Injectable()
export class QuickbooksService {
  private readonly logger = new Logger(QuickbooksService.name);
  /** The token refresh under way, shared by every sale recorded meanwhile. */
  private refreshing: Promise<QbToken | null> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
  ) {}

  // ── config ────────────────────────────────────────────────
  private clientId() { return this.config.get<string>('quickbooks.clientId') || process.env.QUICKBOOKS_CLIENT_ID || ''; }
  private clientSecret() { return this.config.get<string>('quickbooks.clientSecret') || process.env.QUICKBOOKS_CLIENT_SECRET || ''; }
  private redirectUri() { return this.config.get<string>('quickbooks.redirectUri') || process.env.QUICKBOOKS_REDIRECT_URI || ''; }
  private environment() { return (process.env.QUICKBOOKS_ENVIRONMENT || 'production').toLowerCase(); }
  private apiBase() {
    return this.environment() === 'sandbox'
      ? 'https://sandbox-quickbooks.api.intuit.com'
      : 'https://quickbooks.api.intuit.com';
  }
  isConfigured(): boolean {
    return !!(this.clientId() && this.clientSecret() && this.redirectUri());
  }

  // ── token encryption (AES-256-GCM) ────────────────────────
  /**
   * The key these tokens are encrypted under.
   *
   * It used to fall back to the Keycloak admin password and then to a literal
   * published in this repository, with a published salt — so the stored
   * OAuth tokens were decryptable by anyone who read the source. Worse, the
   * borrowed password tied this data to a credential with its own reasons to
   * change: rotating Keycloak silently made the tokens unreadable, which is
   * exactly what happened before this was fixed.
   *
   * It now depends on nothing else and refuses to run without one, because a
   * derived-from-whatever-is-handy key reads as encryption while providing
   * none.
   */
  private key(): Buffer {
    const secret = process.env.QB_ENCRYPTION_KEY;
    if (!secret || secret.length < 16) {
      throw new ServiceUnavailableException(coded(
        'QUICKBOOKS_ENCRYPTION_KEY',
        'QuickBooks is not configured: QB_ENCRYPTION_KEY must be set to a value of at least 16 characters. It is the only thing protecting the stored OAuth tokens and must not be derived from another credential.',
      ));
    }
    return crypto.scryptSync(secret, 'basefyio.quickbooks.v1', 32);
  }
  private encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  }
  private decrypt(blob: string): string {
    const [ivB, tagB, dataB] = blob.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key(), Buffer.from(ivB, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]).toString('utf8');
  }

  // ── OAuth ─────────────────────────────────────────────────
  async getAuthorizeUrl(userId?: string): Promise<string> {
    if (!this.isConfigured()) {
      throw new BadRequestException(coded(
        'QUICKBOOKS_NOT_CONFIGURED',
        'QuickBooks is not configured. Set QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET and QUICKBOOKS_REDIRECT_URI.',
      ));
    }
    const state = crypto.randomBytes(24).toString('hex');
    await this.redis.set(`${STATE_PREFIX}:${state}`, userId || '1', 600);
    const params = new URLSearchParams({
      client_id: this.clientId(),
      response_type: 'code',
      scope: SCOPE,
      redirect_uri: this.redirectUri(),
      state,
    });
    return `${AUTH_URL}?${params.toString()}`;
  }

  async handleCallback(code: string, realmId: string, state: string): Promise<void> {
    const stored = await this.redis.get(`${STATE_PREFIX}:${state}`);
    if (!stored) throw new BadRequestException(coded('QUICKBOOKS_STATE_EXPIRED', 'Invalid or expired OAuth state'));
    await this.redis.del(`${STATE_PREFIX}:${state}`);
    const connectedByUserId = stored !== '1' ? stored : null;

    const basic = Buffer.from(`${this.clientId()}:${this.clientSecret()}`).toString('base64');
    const { data } = await axios.post(
      TOKEN_URL,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.redirectUri(),
      }).toString(),
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } },
    );

    const now = Date.now();
    const companyName = await this.fetchCompanyName(realmId, data.access_token).catch(() => null);

    await this.prisma.quickbooksConnection.upsert({
      where: { id: ROW_ID },
      create: {
        id: ROW_ID,
        realmId,
        accessToken: this.encrypt(data.access_token),
        refreshToken: this.encrypt(data.refresh_token),
        expiresAt: new Date(now + (data.expires_in ?? 3600) * 1000),
        refreshExpiresAt: data.x_refresh_token_expires_in ? new Date(now + data.x_refresh_token_expires_in * 1000) : null,
        companyName,
        environment: this.environment(),
        connectedByUserId,
      },
      update: {
        realmId,
        accessToken: this.encrypt(data.access_token),
        refreshToken: this.encrypt(data.refresh_token),
        expiresAt: new Date(now + (data.expires_in ?? 3600) * 1000),
        refreshExpiresAt: data.x_refresh_token_expires_in ? new Date(now + data.x_refresh_token_expires_in * 1000) : null,
        companyName,
        environment: this.environment(),
        connectedByUserId,
      },
    });
    this.logger.log(`QuickBooks connected: realm ${realmId} (${companyName || 'company'})`);
  }

  /** Return a valid access token + realmId, refreshing if needed. */
  private async getValidToken(): Promise<{ accessToken: string; realmId: string } | null> {
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    if (!conn) return null;

    if (conn.expiresAt.getTime() > Date.now() + 60_000) {
      return { accessToken: this.decrypt(conn.accessToken), realmId: conn.realmId };
    }

    // Many sales are recorded at once when the monthly charges run: they share one refresh, because
    // each refresh replaces the stored refresh token.
    this.refreshing ??= this.refreshToken().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refreshToken(): Promise<QbToken | null> {
    // Read again: a refresh that finished a moment ago has already stored a fresh token.
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    if (!conn) return null;
    if (conn.expiresAt.getTime() > Date.now() + 60_000) {
      return { accessToken: this.decrypt(conn.accessToken), realmId: conn.realmId };
    }
    try {
      return await this.requestTokenRefresh(conn);
    } catch (err) {
      // Another replica may have refreshed first, which can end this one's refresh token.
      const now = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } }).catch(() => null);
      if (now && now.refreshToken !== conn.refreshToken && now.expiresAt.getTime() > Date.now() + 60_000) {
        return { accessToken: this.decrypt(now.accessToken), realmId: now.realmId };
      }
      throw err;
    }
  }

  private async requestTokenRefresh(conn: { refreshToken: string; realmId: string; refreshExpiresAt: Date | null }): Promise<QbToken> {
    const basic = Buffer.from(`${this.clientId()}:${this.clientSecret()}`).toString('base64');
    const { data } = await axios.post(
      TOKEN_URL,
      new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.decrypt(conn.refreshToken) }).toString(),
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } },
    );
    const now = Date.now();
    await this.prisma.quickbooksConnection.update({
      where: { id: ROW_ID },
      data: {
        accessToken: this.encrypt(data.access_token),
        refreshToken: this.encrypt(data.refresh_token),
        expiresAt: new Date(now + (data.expires_in ?? 3600) * 1000),
        refreshExpiresAt: data.x_refresh_token_expires_in ? new Date(now + data.x_refresh_token_expires_in * 1000) : conn.refreshExpiresAt,
      },
    });
    return { accessToken: data.access_token, realmId: conn.realmId };
  }

  /**
   * Token for the sync path: never returns null and never leaks a raw axios
   * error. Failures become a QbSyncError that says why.
   */
  private async requireToken(): Promise<QbToken> {
    let tok: QbToken | null;
    try {
      tok = await this.getValidToken();
    } catch (err: any) {
      const detail = err?.response?.data?.error_description || err?.response?.data?.error || err?.message || 'unknown error';
      throw new QbSyncError(
        'token_refresh_failed',
        `QuickBooks token refresh failed: ${String(detail).slice(0, 300)}`,
        err?.response?.headers?.['intuit_tid'],
      );
    }
    if (!tok) throw new QbSyncError('not_connected', 'QuickBooks not connected');
    return tok;
  }

  private describeFailure(err: any): { error: string; tid: string | null; status?: number } {
    if (err instanceof QbSyncError) return { error: err.message, tid: err.tid ?? null };
    const tid = err?.response?.headers?.['intuit_tid'] ?? null;
    const body = err?.response?.data ? JSON.stringify(err.response.data) : err?.message || 'unknown error';
    return { error: String(body).slice(0, 1000), tid, status: err?.response?.status };
  }

  private invoiceNote(invoice: { id: string; stripeInvoiceId?: string | null }): string {
    return `basefyio invoice ${invoice.stripeInvoiceId || invoice.id}`;
  }

  private async fetchCompanyName(realmId: string, accessToken: string): Promise<string | null> {
    const { data } = await axios.get(
      `${this.apiBase()}/v3/company/${realmId}/companyinfo/${realmId}?minorversion=${MINOR_VERSION}`,
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } },
    );
    return data?.CompanyInfo?.CompanyName ?? null;
  }

  // ── status / settings / disconnect ────────────────────────
  async getStatus() {
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    return {
      configured: this.isConfigured(),
      connected: !!conn,
      companyName: conn?.companyName ?? null,
      realmId: conn?.realmId ?? null,
      environment: conn?.environment ?? this.environment(),
      autoCreate: conn?.autoCreate ?? true,
      connectedAt: conn?.connectedAt ?? null,
      redirectUri: this.redirectUri() || null,
    };
  }

  async setAutoCreate(autoCreate: boolean) {
    await this.prisma.quickbooksConnection.update({ where: { id: ROW_ID }, data: { autoCreate } }).catch(() => {});
    return { autoCreate };
  }

  async disconnect() {
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    if (conn) {
      try {
        const basic = Buffer.from(`${this.clientId()}:${this.clientSecret()}`).toString('base64');
        await axios.post(
          REVOKE_URL,
          { token: this.decrypt(conn.refreshToken) },
          { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' } },
        );
      } catch (err: any) {
        this.logger.warn(`QuickBooks token revoke failed: ${err.message}`);
      }
      await this.prisma.quickbooksConnection.delete({ where: { id: ROW_ID } });
    }
    return { connected: false };
  }

  // ── sales receipt on each sale ────────────────────────────
  /**
   * Fire-and-forget: record a paid invoice as a QuickBooks Sales Receipt + log it.
   * Never throws into the billing path: every failure (not connected, token
   * refresh, invoice missing, API error) is written as a 'failed' log row with
   * the reason.
   */
  async recordSale(invoiceId: string): Promise<void> {
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    if (!conn || !conn.autoCreate) return;

    const inv = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { teamId: true, amountPaid: true, currency: true },
    });
    if (!inv || inv.amountPaid <= 0) return;

    try {
      const res = await this.createSalesReceiptForInvoice(invoiceId);
      await this.prisma.quickbooksSyncLog.create({
        data: {
          invoiceId,
          teamId: inv.teamId,
          salesReceiptId: res.id,
          amountCents: inv.amountPaid,
          currency: inv.currency,
          customerName: res.customerName ?? null,
          status: 'success',
          intuitTid: res.tid ?? null,
        },
      });
    } catch (err: any) {
      const { error, tid, status } = this.describeFailure(err);
      this.logger.error(
        `QuickBooks sales receipt failed for invoice ${invoiceId}` +
          (status ? ` (HTTP ${status})` : '') +
          (tid ? ` [intuit_tid=${tid}]` : '') +
          `: ${error}`,
      );
      await this.prisma.quickbooksSyncLog
        .create({
          data: {
            invoiceId,
            teamId: inv.teamId,
            amountCents: inv.amountPaid,
            currency: inv.currency,
            status: 'failed',
            error,
            intuitTid: tid,
          },
        })
        .catch(() => {});
    }
  }

  /**
   * Create the Sales Receipt for one invoice. Throws QbSyncError (with a reason)
   * instead of returning null. With `lookupExisting`, QuickBooks is searched for
   * a receipt that already carries this invoice's note and that one is returned
   * instead of creating another (used by the manual retry).
   */
  async createSalesReceiptForInvoice(
    invoiceId: string,
    opts: { lookupExisting?: boolean } = {},
  ): Promise<{ id: string; tid?: string; customerName?: string; existing?: boolean }> {
    const tok = await this.requireToken();

    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { team: true, lineItems: true },
    });
    if (!invoice) throw new QbSyncError('invoice_not_found', 'Invoice not found');
    if (invoice.amountPaid <= 0) throw new QbSyncError('invoice_unpaid', 'Invoice has no paid amount');

    if (opts.lookupExisting) {
      const found = await this.findReceiptByNote(tok, invoice.createdAt.toISOString().slice(0, 10), this.invoiceNote(invoice));
      if (found) return { id: found, existing: true };
    }

    const account = await this.prisma.billingAccount.findUnique({ where: { teamId: invoice.teamId } });
    const sub = await this.prisma.subscription.findUnique({ where: { teamId: invoice.teamId }, include: { plan: true } });

    const email = account?.billingEmail || undefined;
    const displayName = account?.companyName || invoice.team?.name || `Team ${invoice.teamId.slice(0, 8)}`;
    const customerId = await this.ensureCustomer(tok, displayName, email);
    const itemId = await this.ensureServiceItem(tok);

    const amount = invoice.amountPaid / 100;
    const desc = invoice.lineItems?.length
      ? invoice.lineItems.map((li) => li.description).join('; ')
      : `basefyio ${sub?.plan?.displayName || 'subscription'}` +
        (invoice.periodStart && invoice.periodEnd
          ? ` (${invoice.periodStart.toISOString().slice(0, 10)} – ${invoice.periodEnd.toISOString().slice(0, 10)})`
          : '');

    const payload: Record<string, unknown> = {
      CustomerRef: { value: customerId },
      Line: [
        {
          Amount: amount,
          DetailType: 'SalesItemLineDetail',
          Description: desc,
          SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: amount },
        },
      ],
      ...(email ? { BillEmail: { Address: email } } : {}),
      PrivateNote: this.invoiceNote(invoice),
      TxnDate: invoice.createdAt.toISOString().slice(0, 10),
      CurrencyRef: { value: (invoice.currency || 'usd').toUpperCase() },
    };

    const resp = await axios.post(
      `${this.apiBase()}/v3/company/${tok.realmId}/salesreceipt?minorversion=${MINOR_VERSION}`,
      payload,
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${tok.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' } },
    );
    const id = resp.data?.SalesReceipt?.Id;
    // Capture Intuit's transaction id (intuit_tid) — required for support triage.
    const tid = resp.headers?.['intuit_tid'];
    if (!id) throw new QbSyncError('no_receipt_id', 'QuickBooks response contained no SalesReceipt id', tid);
    this.logger.log(
      `QuickBooks SalesReceipt ${id} created for invoice ${invoice.id} ($${amount})` +
        (tid ? ` [intuit_tid=${tid}]` : ''),
    );
    return { id, tid, customerName: displayName };
  }

  /**
   * Look for a Sales Receipt that already carries this invoice's PrivateNote.
   * PrivateNote is not a reliable query filter, so receipts of the invoice's
   * TxnDate are fetched and matched exactly. Fails closed: if QuickBooks cannot
   * be searched, no new receipt is created.
   */
  private async findReceiptByNote(tok: QbToken, txnDate: string, note: string): Promise<string | null> {
    try {
      const page = 500;
      for (let start = 1; start <= 5000; start += page) {
        const q = await this.qbQuery(
          tok,
          `SELECT Id, PrivateNote FROM SalesReceipt WHERE TxnDate = '${txnDate}' STARTPOSITION ${start} MAXRESULTS ${page}`,
        );
        const rows: any[] = q.SalesReceipt ?? [];
        const hit = rows.find((r) => r.PrivateNote === note);
        if (hit) return String(hit.Id);
        if (rows.length < page) return null;
      }
      return null;
    } catch (err: any) {
      throw new QbSyncError(
        'lookup_failed',
        `Could not check QuickBooks for an existing receipt, so nothing was created: ${this.describeFailure(err).error}`,
        err?.response?.headers?.['intuit_tid'],
      );
    }
  }

  /**
   * Manually re-attempt one failed sync log. Idempotent per invoice: a receipt is
   * created only when no log row for the invoice already holds a success with a
   * receipt id, and (best effort) QuickBooks has no receipt with the invoice's
   * note. Concurrent attempts on the same invoice are serialised by a Redis lock;
   * the loser gets 409. No automatic or bulk retry exists.
   */
  async retryFailedSync(logId: string): Promise<{
    outcome: 'created' | 'already_synced';
    salesReceiptId: string;
    url: string;
  }> {
    const row = await this.prisma.quickbooksSyncLog.findUnique({ where: { id: logId } });
    if (!row) throw new NotFoundException(coded('QUICKBOOKS_LOG_NOT_FOUND', 'Sync log not found'));
    if (row.status === 'success' && row.salesReceiptId) {
      return { outcome: 'already_synced', salesReceiptId: row.salesReceiptId, url: this.salesReceiptUrl(row.salesReceiptId) };
    }
    if (row.status !== 'failed') {
      throw new BadRequestException(coded('QUICKBOOKS_NOT_FAILED', `Only failed syncs can be retried (this one is "${row.status}")`, { status: row.status }));
    }
    if (row.invoiceId === 'TEST') throw new BadRequestException(coded('QUICKBOOKS_TEST_RECEIPT', 'Test receipts cannot be retried'));

    const lockKey = `${RETRY_LOCK_PREFIX}:${row.invoiceId}`;
    const token = crypto.randomBytes(12).toString('hex');
    let locked = false;
    try {
      locked = await this.redis.tryLock(lockKey, token, RETRY_LOCK_TTL_SECONDS);
    } catch {
      throw new ServiceUnavailableException(coded('QUICKBOOKS_LOCK_UNAVAILABLE', 'Retry lock unavailable; nothing was sent to QuickBooks. Try again shortly.'));
    }
    if (!locked) throw new ConflictException(coded('QUICKBOOKS_RETRY_RUNNING', 'A retry for this invoice is already running'));

    try {
      // Re-check under the lock: a concurrent attempt may have finished first.
      const done = await this.prisma.quickbooksSyncLog.findFirst({
        where: { invoiceId: row.invoiceId, status: 'success', salesReceiptId: { not: null } },
        select: { salesReceiptId: true },
      });
      if (done?.salesReceiptId) {
        return { outcome: 'already_synced', salesReceiptId: done.salesReceiptId, url: this.salesReceiptUrl(done.salesReceiptId) };
      }

      let res: { id: string; tid?: string; customerName?: string; existing?: boolean };
      try {
        res = await this.createSalesReceiptForInvoice(row.invoiceId, { lookupExisting: true });
      } catch (err: any) {
        const { error, tid } = this.describeFailure(err);
        this.logger.error(`QuickBooks retry failed for invoice ${row.invoiceId} (log ${logId}): ${error}`);
        await this.prisma.quickbooksSyncLog
          .updateMany({ where: { id: logId, status: 'failed' }, data: { error, intuitTid: tid } })
          .catch(() => {});
        const refusal = quickbooksRefusal(error);
        if (err instanceof QbSyncError && err.reason === 'not_connected') throw new BadRequestException(refusal);
        if (err instanceof QbSyncError && err.reason === 'invoice_not_found') throw new NotFoundException(refusal);
        throw new BadGatewayException(refusal);
      }

      await this.prisma.quickbooksSyncLog.updateMany({
        where: { id: logId, status: 'failed' },
        data: {
          status: 'success',
          salesReceiptId: res.id,
          error: null,
          intuitTid: res.tid ?? row.intuitTid,
          ...(res.customerName ? { customerName: res.customerName } : {}),
        },
      });
      this.logger.log(
        `QuickBooks retry for invoice ${row.invoiceId}: ${res.existing ? 'adopted existing' : 'created'} SalesReceipt ${res.id}`,
      );
      return { outcome: res.existing ? 'already_synced' : 'created', salesReceiptId: res.id, url: this.salesReceiptUrl(res.id) };
    } finally {
      await this.redis.releaseLock(lockKey, token).catch(() => {});
    }
  }

  /**
   * Read-only: history rows recorded as 'success' without a receipt id (the old
   * bug: not connected / refresh failure was logged as success). Never writes
   * and never resends anything.
   */
  async getSuspectSyncs(limit = 200) {
    const where = { status: 'success', salesReceiptId: null };
    const [count, agg, rows] = await Promise.all([
      this.prisma.quickbooksSyncLog.count({ where }),
      this.prisma.quickbooksSyncLog.aggregate({ where, _sum: { amountCents: true } }),
      this.prisma.quickbooksSyncLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
    ]);
    const covered = rows.length
      ? await this.prisma.quickbooksSyncLog.findMany({
          where: { invoiceId: { in: rows.map((r) => r.invoiceId) }, status: 'success', salesReceiptId: { not: null } },
          select: { invoiceId: true },
        })
      : [];
    const coveredIds = new Set(covered.map((c) => c.invoiceId));
    return {
      count,
      totalAmountCents: agg._sum.amountCents ?? 0,
      shown: rows.length,
      rows: rows.map((r) => ({
        id: r.id,
        invoiceId: r.invoiceId,
        teamId: r.teamId,
        amountCents: r.amountCents,
        currency: r.currency,
        customerName: r.customerName,
        intuitTid: r.intuitTid,
        createdAt: r.createdAt,
        hasReceiptElsewhere: coveredIds.has(r.invoiceId),
      })),
    };
  }

  private salesReceiptUrl(id: string): string {
    const base = this.environment() === 'sandbox' ? 'https://app.sandbox.qbo.intuit.com' : 'https://app.qbo.intuit.com';
    return `${base}/app/salesreceipt?txnId=${id}`;
  }

  /**
   * Reconcile local sync log against QuickBooks: any receipt we recorded as
   * 'success' that no longer exists in QuickBooks (e.g. the user deleted it) is
   * marked 'deleted' so the dashboard stays in sync automatically.
   */
  private async reconcileDeletions(tok: { accessToken: string; realmId: string }): Promise<void> {
    const candidates = await this.prisma.quickbooksSyncLog.findMany({
      where: { status: 'success', salesReceiptId: { not: null } },
      select: { id: true, salesReceiptId: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    if (!candidates.length) return;

    const ids = candidates.map((c) => c.salesReceiptId!).filter(Boolean);
    const existing = new Set<string>();
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const q = await this.qbQuery(
        tok,
        `SELECT Id FROM SalesReceipt WHERE Id IN (${chunk.map((x) => `'${x}'`).join(',')})`,
      );
      for (const r of q.SalesReceipt ?? []) existing.add(String(r.Id));
    }

    const goneIds = candidates.filter((c) => !existing.has(String(c.salesReceiptId))).map((c) => c.id);
    if (goneIds.length) {
      await this.prisma.quickbooksSyncLog.updateMany({ where: { id: { in: goneIds } }, data: { status: 'deleted' } });
      this.logger.log(`QuickBooks reconcile: ${goneIds.length} receipt(s) deleted in QB -> marked deleted locally`);
    }
  }

  /** Full dashboard: local sync summary/log + live QuickBooks company & recent Sales Receipts. */
  async getDashboard(limit = 25) {
    const conn = await this.prisma.quickbooksConnection.findUnique({ where: { id: ROW_ID } });
    if (!conn) return { connected: false, configured: this.isConfigured() };

    let tok: { accessToken: string; realmId: string } | null = null;
    try {
      tok = await this.getValidToken();
    } catch {
      tok = null;
    }

    // Auto-sync deletions before computing counts (best-effort).
    if (tok) {
      try {
        await this.reconcileDeletions(tok);
      } catch {
        /* token/API hiccup — skip, never mark deleted on uncertainty */
      }
    }

    const [success, failed, deleted, recentLog, agg] = await Promise.all([
      this.prisma.quickbooksSyncLog.count({ where: { status: 'success', salesReceiptId: { not: null } } }),
      this.prisma.quickbooksSyncLog.count({ where: { status: 'failed' } }),
      this.prisma.quickbooksSyncLog.count({ where: { status: 'deleted' } }),
      this.prisma.quickbooksSyncLog.findMany({ orderBy: { createdAt: 'desc' }, take: limit }),
      this.prisma.quickbooksSyncLog.aggregate({ where: { status: 'success', salesReceiptId: { not: null } }, _sum: { amountCents: true } }),
    ]);

    let live: any = { available: false };
    if (tok) {
      try {
        const companyQ = await this.qbQuery(tok, 'SELECT * FROM CompanyInfo');
        const ci = companyQ.CompanyInfo?.[0];
        const receiptsQ = await this.qbQuery(
          tok,
          `SELECT * FROM SalesReceipt ORDERBY TxnDate DESC MAXRESULTS ${Math.min(limit, 50)}`,
        );
        const list = (receiptsQ.SalesReceipt ?? []).map((r: any) => ({
          id: r.Id,
          docNumber: r.DocNumber ?? null,
          total: Number(r.TotalAmt) || 0,
          currency: r.CurrencyRef?.value ?? null,
          customer: r.CustomerRef?.name ?? null,
          txnDate: r.TxnDate ?? null,
          privateNote: r.PrivateNote ?? null,
          url: this.salesReceiptUrl(r.Id),
        }));
        live = {
          available: true,
          company: ci
            ? { name: ci.CompanyName, legalName: ci.LegalName, country: ci.Country, email: ci.Email?.Address ?? null }
            : null,
          salesReceiptCount: list.length,
          salesReceiptTotal: list.reduce((s: number, r: any) => s + r.total, 0),
          salesReceipts: list,
        };
      } catch (err: any) {
        live = { available: false, error: err?.response?.data ? JSON.stringify(err.response.data) : err.message };
      }
    }

    return {
      connected: true,
      configured: true,
      companyName: conn.companyName,
      realmId: conn.realmId,
      environment: conn.environment,
      autoCreate: conn.autoCreate,
      connectedAt: conn.connectedAt,
      summary: {
        totalSynced: success,
        success,
        failed,
        deleted,
        totalAmountCents: agg._sum.amountCents ?? 0,
        lastSyncAt: recentLog[0]?.createdAt ?? null,
      },
      recentSyncs: recentLog.map((l) => ({
        id: l.id,
        invoiceId: l.invoiceId,
        salesReceiptId: l.salesReceiptId,
        amountCents: l.amountCents,
        currency: l.currency,
        customerName: l.customerName,
        status: l.status,
        error: l.error,
        ...codeBeside('errorCode', quickbooksErrorCode, l.error),
        intuitTid: l.intuitTid,
        createdAt: l.createdAt,
        url: l.salesReceiptId ? this.salesReceiptUrl(l.salesReceiptId) : null,
      })),
      live,
    };
  }

  /** Create a clearly-marked $1 TEST Sales Receipt to verify the connection on screen. */
  async createTestSalesReceipt() {
    const tok = await this.getValidToken();
    if (!tok) throw new BadRequestException(coded('QUICKBOOKS_NOT_CONNECTED', 'QuickBooks is not connected'));
    const customerId = await this.ensureCustomer(tok, 'basefyio Test Customer', 'test@basefyio.com');
    const itemId = await this.ensureServiceItem(tok);
    const resp = await axios.post(
      `${this.apiBase()}/v3/company/${tok.realmId}/salesreceipt?minorversion=${MINOR_VERSION}`,
      {
        CustomerRef: { value: customerId },
        Line: [
          {
            Amount: 1.0,
            DetailType: 'SalesItemLineDetail',
            Description: 'basefyio connection test — safe to delete',
            SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: 1.0 },
          },
        ],
        PrivateNote: 'TEST — basefyio QuickBooks connection verification. Safe to delete.',
        CurrencyRef: { value: 'USD' },
      },
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${tok.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' } },
    );
    const id = resp.data?.SalesReceipt?.Id;
    await this.prisma.quickbooksSyncLog.create({
      data: {
        invoiceId: 'TEST',
        salesReceiptId: id ?? null,
        amountCents: 100,
        currency: 'usd',
        customerName: 'basefyio Test Customer',
        status: 'success',
        intuitTid: resp.headers?.['intuit_tid'] ?? null,
      },
    });
    this.logger.log(`QuickBooks TEST SalesReceipt ${id} created`);
    return { id, docNumber: resp.data?.SalesReceipt?.DocNumber ?? null, url: id ? this.salesReceiptUrl(id) : null, amount: 1.0 };
  }

  private async qbQuery(tok: { accessToken: string; realmId: string }, query: string): Promise<any> {
    const { data } = await axios.get(
      `${this.apiBase()}/v3/company/${tok.realmId}/query?query=${encodeURIComponent(query)}&minorversion=${MINOR_VERSION}`,
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${tok.accessToken}`, Accept: 'application/json' } },
    );
    return data?.QueryResponse ?? {};
  }

  private async ensureCustomer(tok: { accessToken: string; realmId: string }, displayName: string, email?: string): Promise<string> {
    // Prefer match by email, then by display name.
    if (email) {
      const r = await this.qbQuery(tok, `SELECT Id FROM Customer WHERE PrimaryEmailAddr = ${qbLiteral(email)}`);
      if (r.Customer?.[0]?.Id) return r.Customer[0].Id;
    }
    const byName = await this.qbQuery(tok, `SELECT Id FROM Customer WHERE DisplayName = ${qbLiteral(displayName)}`);
    if (byName.Customer?.[0]?.Id) return byName.Customer[0].Id;

    const { data } = await axios.post(
      `${this.apiBase()}/v3/company/${tok.realmId}/customer?minorversion=${MINOR_VERSION}`,
      { DisplayName: displayName, ...(email ? { PrimaryEmailAddr: { Address: email } } : {}) },
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${tok.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' } },
    );
    return data.Customer.Id;
  }

  private async ensureServiceItem(tok: { accessToken: string; realmId: string }): Promise<string> {
    const existing = await this.qbQuery(tok, `SELECT Id FROM Item WHERE Name = 'basefyio subscription'`);
    if (existing.Item?.[0]?.Id) return existing.Item[0].Id;

    // Need an income account to create a Service item.
    const acct = await this.qbQuery(tok, `SELECT Id FROM Account WHERE AccountType = 'Income' MAXRESULTS 1`);
    const incomeAccountId = acct.Account?.[0]?.Id;
    const { data } = await axios.post(
      `${this.apiBase()}/v3/company/${tok.realmId}/item?minorversion=${MINOR_VERSION}`,
      {
        Name: 'basefyio subscription',
        Type: 'Service',
        ...(incomeAccountId ? { IncomeAccountRef: { value: incomeAccountId } } : {}),
      },
      { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${tok.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' } },
    );
    return data.Item.Id;
  }
}
