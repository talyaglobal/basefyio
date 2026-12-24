import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { RedisService } from '../redis/redis.service';
import {
  ChangelogListEntry,
  announceableEntries,
  entriesForUser,
  isExcludedEmail,
  parseExcludeList,
  renderDigest,
  unsubscribeHeaders,
} from './announcement-content';
import { signUnsubscribeToken, unsubscribeSigningKey, verifyUnsubscribeToken } from './announcement-token';

export type AnnouncementMode = 'off' | 'preview' | 'live';

export interface AnnouncementSettings {
  enabled: boolean;
  mode: AnnouncementMode;
  previewTo: string;
  from: string;
  maxPerRun: number;
  paceMs: number;
  lookbackDays: number;
  exclude: string;
  changelogUrl: string;
  unsubscribeSecret: string;
}

export interface AnnouncementRunReport {
  enabled: boolean;
  mode: AnnouncementMode;
  dryRun: boolean;
  /** Why nothing was sent, when nothing was. */
  skipped?: string;
  entries: { slug: string; title: string; kind: string; version?: string; date: string }[];
  /** Subscribed users with an address that may be mailed. */
  eligibleUsers: number;
  optedOut: number;
  excluded: number;
  /** Users who have at least one entry they were not mailed yet. */
  recipients: number;
  /** Of those, how many this run would send to (the per-run cap). */
  wouldSend: number;
  sent: number;
  failed: number;
  /** Dry run: the subject and HTML of the first recipient's mail (or the preview mail). */
  sample?: { to: string; subject: string; html: string };
}

const LOCK_KEY = 'basefyio:announcement-mail:run';
const LOCK_TTL_MS = 60 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Product news mail (owner, 2026-12-08): a weekly digest of new features and
 * improvements from the changelog, from `basefyio <noreply@basefyio.com>`, to
 * every customer who opted in (marketing_consent_at set) and has not withdrawn. Off by default.
 *
 * Idempotent: every (user, changelog entry) pair that was mailed is recorded in
 * announcement_mail_log, so a re-run, a second replica or a manual trigger
 * never sends the same entry to the same person twice.
 */
@Injectable()
export class AnnouncementMailService {
  private readonly logger = new Logger(AnnouncementMailService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  get settings(): AnnouncementSettings {
    const s = this.config.get<Partial<AnnouncementSettings>>('announcementMail') ?? {};
    return {
      enabled: s.enabled === true,
      mode: s.mode === 'preview' || s.mode === 'live' ? s.mode : 'off',
      previewTo: s.previewTo ?? '',
      from: s.from || 'basefyio <noreply@basefyio.com>',
      maxPerRun: s.maxPerRun && s.maxPerRun > 0 ? s.maxPerRun : 200,
      paceMs: s.paceMs ?? 700,
      lookbackDays: s.lookbackDays && s.lookbackDays > 0 ? s.lookbackDays : 14,
      exclude: s.exclude ?? '',
      changelogUrl: s.changelogUrl ?? '',
      unsubscribeSecret: s.unsubscribeSecret ?? '',
    };
  }

  private get appUrl(): string {
    return (this.config.get<string>('appUrl') || 'http://localhost:3000').replace(/\/+$/, '');
  }

  private get publicApiUrl(): string {
    return (this.config.get<string>('publicApiUrl') || 'http://localhost:4000').replace(/\/+$/, '');
  }

  private signingKey(): string | null {
    return unsubscribeSigningKey(this.settings.unsubscribeSecret, process.env.DB_CRED_ENC_KEY);
  }

  /** The footer link (a dashboard page that works signed out) and the one-click header target (the API). */
  unsubscribeLinks(userId: string): { page: string; oneClick: string } | null {
    const key = this.signingKey();
    if (!key) return null;
    const token = encodeURIComponent(signUnsubscribeToken(userId, key));
    return {
      page: `${this.appUrl}/unsubscribe?token=${token}`,
      oneClick: `${this.publicApiUrl}/api/mail/unsubscribe?token=${token}`,
    };
  }

  // ── Subscription state ──────────────────────────────────────

  async unsubscribeByToken(token: string): Promise<boolean> {
    const userId = verifyUnsubscribeToken(token, this.signingKey());
    if (!userId) return false;
    // Withdrawal of consent. updateMany: an unknown or deleted user is not an error, and an earlier opt-out keeps its date.
    await this.prisma.user.updateMany({
      where: { id: userId, marketingOptOutAt: null },
      data: { marketingOptOutAt: new Date() },
    });
    return true;
  }

  async resubscribeByToken(token: string): Promise<boolean> {
    const userId = verifyUnsubscribeToken(token, this.signingKey());
    if (!userId) return false;
    // A deliberate click on "resubscribe" is a fresh, explicit opt-in.
    await this.grantConsent(userId, 'resubscribe_link');
    return true;
  }

  private async grantConsent(userId: string, source: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id: userId },
      data: { marketingOptOutAt: null, marketingConsentAt: new Date(), marketingConsentSource: source },
    });
  }

  async getPreference(userId: string): Promise<{ productNews: boolean }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { marketingOptOutAt: true, marketingConsentAt: true },
    });
    // Subscribed only with a recorded opt-in that has not been withdrawn.
    return { productNews: !!u?.marketingConsentAt && !u?.marketingOptOutAt };
  }

  async setPreference(userId: string, productNews: boolean): Promise<{ productNews: boolean }> {
    if (productNews) {
      await this.grantConsent(userId, 'account_settings');
    } else {
      await this.prisma.user.updateMany({
        where: { id: userId, marketingOptOutAt: null },
        data: { marketingOptOutAt: new Date() },
      });
    }
    return this.getPreference(userId);
  }

  // ── The digest ──────────────────────────────────────────────

  async fetchChangelog(): Promise<ChangelogListEntry[]> {
    const url = this.settings.changelogUrl || `${this.appUrl}/api/changelog`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`changelog ${url} answered ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body)) throw new Error(`changelog ${url} did not return a list`);
    return body as ChangelogListEntry[];
  }

  /** Tuesday 10:00 Istanbul time. Does nothing unless enabled and the mode is preview or live. */
  @Cron('0 10 * * 2', { name: 'announcement-mail', timeZone: 'Europe/Istanbul' })
  async scheduledRun(): Promise<void> {
    const s = this.settings;
    if (!s.enabled || s.mode === 'off') return;
    try {
      const r = await this.run();
      this.logger.log(
        `[ANNOUNCE] mode=${r.mode} entries=${r.entries.length} recipients=${r.recipients} sent=${r.sent} failed=${r.failed}${r.skipped ? ` skipped=${r.skipped}` : ''}`,
      );
    } catch (err: any) {
      this.logger.error(`[ANNOUNCE] run failed: ${err?.message ?? err}`);
    }
  }

  /**
   * One run. `dryRun` renders and counts but never sends or writes; it works in
   * every mode, so the owner can look before switching anything on.
   */
  async run(opts: { dryRun?: boolean; now?: Date; changelog?: ChangelogListEntry[] } = {}): Promise<AnnouncementRunReport> {
    const s = this.settings;
    const dryRun = opts.dryRun === true;
    const now = opts.now ?? new Date();
    const report: AnnouncementRunReport = {
      enabled: s.enabled,
      mode: s.mode,
      dryRun,
      entries: [],
      eligibleUsers: 0,
      optedOut: 0,
      excluded: 0,
      recipients: 0,
      wouldSend: 0,
      sent: 0,
      failed: 0,
    };

    if (!dryRun && (!s.enabled || s.mode === 'off')) {
      report.skipped = 'disabled (ANNOUNCEMENT_MAIL_ENABLED / ANNOUNCEMENT_MAIL_MODE)';
      return report;
    }
    if (!this.signingKey()) {
      report.skipped = 'no unsubscribe signing key (set ANNOUNCEMENT_UNSUBSCRIBE_SECRET or DB_CRED_ENC_KEY)';
      return report;
    }

    const entries = announceableEntries(opts.changelog ?? (await this.fetchChangelog()), now, s.lookbackDays);
    report.entries = entries.map(({ slug, title, kind, version, date }) => ({ slug, title, kind, version, date }));
    if (!entries.length) {
      report.skipped = 'no new feature or improvement entries in the lookback window';
      return report;
    }

    if (!dryRun && s.mode === 'preview') return this.sendPreview(entries, report);

    const lockId = dryRun ? null : await this.acquireLock();
    if (!dryRun && lockId === false) {
      report.skipped = 'another run is in progress';
      return report;
    }
    try {
      return await this.runLive(entries, report, dryRun, s);
    } finally {
      if (!dryRun) await this.releaseLock(lockId as string | null);
    }
  }

  private async runLive(
    entries: ChangelogListEntry[],
    report: AnnouncementRunReport,
    dryRun: boolean,
    s: AnnouncementSettings,
  ): Promise<AnnouncementRunReport> {
    const extraExcluded = parseExcludeList(s.exclude);
    report.optedOut = await this.prisma.user.count({ where: { marketingOptOutAt: { not: null } } });
    const users = await this.prisma.user.findMany({
      // Opt-in only: a recorded consent that has not been withdrawn.
      where: { marketingConsentAt: { not: null }, marketingOptOutAt: null },
      select: { id: true, email: true, firstName: true, createdAt: true, locale: true },
      orderBy: { createdAt: 'asc' },
    });
    const eligible = users.filter((u) => !isExcludedEmail(u.email, extraExcluded));
    report.excluded = users.length - eligible.length;
    report.eligibleUsers = eligible.length;

    const logs = await this.prisma.announcementMailLog.findMany({
      where: { entrySlug: { in: entries.map((e) => e.slug) } },
      select: { userId: true, entrySlug: true },
    });
    const sentByUser = new Map<string, Set<string>>();
    for (const l of logs) {
      if (!sentByUser.has(l.userId)) sentByUser.set(l.userId, new Set());
      sentByUser.get(l.userId)!.add(l.entrySlug);
    }

    const plan = eligible
      .map((u) => ({ user: u, items: entriesForUser(entries, sentByUser.get(u.id) ?? new Set(), u.createdAt) }))
      .filter((p) => p.items.length > 0);
    report.recipients = plan.length;
    const batch = plan.slice(0, s.maxPerRun);
    report.wouldSend = batch.length;

    if (dryRun) {
      const first = batch[0];
      const links = this.unsubscribeLinks(first?.user.id ?? 'dry-run');
      const mail = renderDigest({
        entries: first?.items ?? entries,
        firstName: first?.user.firstName,
        appUrl: this.appUrl,
        unsubscribeUrl: links!.page,
      }, first ? await this.email.languageFor(first.user.email, { userLocale: first.user.locale }) : 'en');
      report.sample = { to: first?.user.email ?? '(no recipient)', ...mail };
      return report;
    }

    for (let i = 0; i < batch.length; i++) {
      const { user, items } = batch[i];
      // The user may have unsubscribed while this run was under way.
      const fresh = await this.prisma.user.findUnique({ where: { id: user.id }, select: { marketingOptOutAt: true, marketingConsentAt: true } });
      if (!fresh || fresh.marketingOptOutAt || !fresh.marketingConsentAt) continue;

      const links = this.unsubscribeLinks(user.id)!;
      const mail = renderDigest(
        { entries: items, firstName: user.firstName, appUrl: this.appUrl, unsubscribeUrl: links.page },
        await this.email.languageFor(user.email, { userLocale: user.locale }),
      );
      // Recorded before the mail leaves, one row per entry: when the record cannot be written nothing is sent, and a run
      // that dies in between costs one digest instead of sending the same one again tomorrow.
      const { count } = await this.prisma.announcementMailLog.createMany({
        data: items.map((e) => ({ userId: user.id, email: user.email, entrySlug: e.slug, version: e.version ?? null })),
        skipDuplicates: true,
      });
      if (count === 0) continue; // another run took this person meanwhile
      const mine = { userId: user.id, entrySlug: { in: items.map((e) => e.slug) }, messageId: null };
      const result = await this.email.sendAnnouncement({
        to: user.email,
        subject: mail.subject,
        html: mail.html,
        from: s.from,
        headers: unsubscribeHeaders(links.oneClick),
      });
      if (result) {
        report.sent++;
        await this.prisma.announcementMailLog
          .updateMany({ where: mine, data: { messageId: result.id } })
          .catch((err: any) => this.logger.warn(`[ANNOUNCE] message id not recorded: ${err?.message ?? err}`));
      } else {
        report.failed++;
        await this.prisma.announcementMailLog.deleteMany({ where: mine }); // not sent: the next run tries again
      }
      if (s.paceMs > 0 && i < batch.length - 1) await sleep(s.paceMs);
    }
    return report;
  }

  /** Preview mode: the whole digest to ANNOUNCEMENT_MAIL_PREVIEW_TO only; nothing is logged. */
  private async sendPreview(entries: ChangelogListEntry[], report: AnnouncementRunReport): Promise<AnnouncementRunReport> {
    const s = this.settings;
    const to = s.previewTo.trim();
    if (!to || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) {
      report.skipped = 'preview mode needs a single address in ANNOUNCEMENT_MAIL_PREVIEW_TO';
      return report;
    }
    const owner = await this.prisma.user.findFirst({
      where: { email: { equals: to, mode: 'insensitive' } },
      select: { id: true, firstName: true, locale: true },
    });
    const links = this.unsubscribeLinks(owner?.id ?? 'preview')!;
    const mail = renderDigest(
      { entries, firstName: owner?.firstName, appUrl: this.appUrl, unsubscribeUrl: links.page },
      await this.email.languageFor(to, { userLocale: owner?.locale ?? null }),
    );
    report.recipients = 1;
    report.wouldSend = 1;
    const result = await this.email.sendAnnouncement({
      to,
      subject: `[Preview] ${mail.subject}`,
      html: mail.html,
      from: s.from,
      headers: unsubscribeHeaders(links.oneClick),
    });
    if (result) report.sent = 1;
    else report.failed = 1;
    return report;
  }

  /** A cross-replica lock: the id when taken, null when Redis is unavailable (in-process guard only), false when held elsewhere. */
  private async acquireLock(): Promise<string | null | false> {
    if (this.running) return false;
    this.running = true;
    const id = randomBytes(8).toString('hex');
    try {
      const client = this.redis?.getDurableClient();
      if (!client) return null;
      const ok = await client.set(LOCK_KEY, id, 'PX', LOCK_TTL_MS, 'NX');
      if (ok !== 'OK') {
        this.running = false;
        return false;
      }
      return id;
    } catch (err: any) {
      this.logger.warn(`[ANNOUNCE] Redis lock unavailable (${err?.message ?? err}); in-process guard only`);
      return null;
    }
  }

  private async releaseLock(id: string | null): Promise<void> {
    this.running = false;
    if (!id) return;
    try {
      const client = this.redis?.getDurableClient();
      if (client && (await client.get(LOCK_KEY)) === id) await client.del(LOCK_KEY);
    } catch {
      /* the TTL frees it */
    }
  }
}
