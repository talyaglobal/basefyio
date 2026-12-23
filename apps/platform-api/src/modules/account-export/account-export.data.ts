import type { PrismaService } from '../../prisma/prisma.service';

/**
 * What goes into a user's own data export ("Download my data", GDPR Art. 15/20, KVKK m.11).
 *
 * Every query here is scoped to the caller: a `userId`/`actorUserId` filter, or a team the
 * caller is a member of. Fields are picked one by one (`select`), never whole rows, so a
 * column added later (a token hash, a secret) does not reach the archive by itself.
 * Never included: password material, token hashes or secrets, service keys, other people's
 * personal data, project data (that has its own export).
 */

/** Audit rows are many for an active account; the newest are kept and the README says so. */
export const AUDIT_EXPORT_MAX_ROWS = 50_000;
const AUDIT_PAGE = 5_000;

/** Only these keys of an audit row's metadata are exported: the request the user made. */
const AUDIT_METADATA_KEYS = ['method', 'url', 'statusCode', 'ipAddress', 'userAgent'] as const;

/** Keycloak user attributes that record the user's consent. Nothing else is read from Keycloak. */
const CONSENT_ATTRIBUTES = [
  'termsAcceptedAt',
  'termsVersion',
  'privacyVersion',
  'marketingConsentAt',
  'marketingConsentSource',
] as const;

export interface AccountExportFiles {
  /** File name in the archive → JSON value. */
  json: Record<string, unknown>;
  readme: string;
}

/** Reads the consent attributes of the platform user from Keycloak; null when the user is not there. */
export type ConsentAttributeReader = (userId: string) => Promise<Record<string, unknown> | null>;

type Db = Pick<
  PrismaService,
  | 'user'
  | 'teamMember'
  | 'subscription'
  | 'invoice'
  | 'billingAccount'
  | 'platformApiToken'
  | 'auditLog'
  | 'feedback'
  | 'feedbackComment'
  | 'migrationConsent'
>;

function firstAttr(attrs: Record<string, unknown> | null, name: string): string | null {
  const raw = attrs?.[name];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && v !== '' ? v : null;
}

/** The url of a request without its query string (a query may carry a one-time token). */
function pathOnly(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

export function pickAuditMetadata(meta: unknown): Record<string, unknown> | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const m = meta as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of AUDIT_METADATA_KEYS) {
    if (m[k] === undefined || m[k] === null) continue;
    out[k] = k === 'url' ? pathOnly(m[k]) : m[k];
  }
  return Object.keys(out).length ? out : null;
}

/** Attachments of a feedback item or comment: where the file is and what it is, nothing else. */
function pickAttachments(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => a && typeof a === 'object')
    .map((a: any) => ({
      url: typeof a.url === 'string' ? a.url : null,
      mimeType: typeof a.mimeType === 'string' ? a.mimeType : null,
      kind: typeof a.kind === 'string' ? a.kind : null,
    }));
}

export async function collectAccountExport(
  db: Db,
  userId: string,
  readConsentAttributes: ConsentAttributeReader,
  now: Date = new Date(),
): Promise<AccountExportFiles> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      avatarUrl: true,
      githubUsername: true,
      createdAt: true,
      lastLoginAt: true,
      mfaEnrolledAt: true,
      notifySignIn: true,
      notifySignInNewDevice: true,
      notifyTeamInvite: true,
      notifyBrowserPush: true,
      toursAutoEnabled: true,
      toursSeen: true,
      locale: true,
      marketingConsentAt: true,
      marketingConsentSource: true,
      marketingOptOutAt: true,
      disabledAt: true,
    },
  });
  if (!user) throw new Error('User not found');

  const attrs = await readConsentAttributes(userId);

  const memberships = await db.teamMember.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      createdAt: true,
      team: { select: { id: true, name: true, slug: true, kind: true, personalForUserId: true, createdAt: true } },
    },
  });

  // Billing: only organizations the user owns (the owner is the one billed); the billing
  // address only for the user's own personal organization, since a company's billing contact
  // may be someone else.
  const ownedTeamIds = memberships.filter((m) => m.role === 'OWNER').map((m) => m.team.id);
  const personalTeamIds = memberships.filter((m) => m.team.personalForUserId === userId).map((m) => m.team.id);

  const [subscriptions, invoices, billingAccounts] = ownedTeamIds.length
    ? await Promise.all([
        db.subscription.findMany({
          where: { teamId: { in: ownedTeamIds } },
          select: {
            teamId: true,
            status: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            nextBillingDate: true,
            cancelAtPeriodEnd: true,
            studentDiscountPercent: true,
            studentVerifiedAt: true,
            createdAt: true,
            plan: { select: { name: true, displayName: true } },
          },
        }),
        db.invoice.findMany({
          where: { teamId: { in: ownedTeamIds } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            teamId: true,
            status: true,
            amountDue: true,
            amountPaid: true,
            currency: true,
            periodStart: true,
            periodEnd: true,
            createdAt: true,
          },
        }),
        personalTeamIds.length
          ? db.billingAccount.findMany({
              where: { teamId: { in: personalTeamIds.filter((id) => ownedTeamIds.includes(id)) } },
              select: {
                teamId: true,
                companyName: true,
                taxId: true,
                vatNumber: true,
                addressLine1: true,
                addressLine2: true,
                city: true,
                state: true,
                postalCode: true,
                country: true,
                billingEmail: true,
                phone: true,
                updatedAt: true,
              },
            })
          : Promise.resolve([]),
      ])
    : [[], [], []];

  const apiTokens = await db.platformApiToken.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    // Never tokenHash: the prefix is enough to recognise a token.
    select: {
      id: true,
      name: true,
      tokenPrefix: true,
      scopes: true,
      status: true,
      teamId: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  const audit: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  let truncated = false;
  for (;;) {
    const page = await db.auditLog.findMany({
      where: { actorUserId: userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: AUDIT_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      // Never beforeJson/afterJson: they hold snapshots of other entities and other people.
      select: {
        id: true,
        createdAt: true,
        action: true,
        resourceType: true,
        resourceId: true,
        severity: true,
        success: true,
        metadataJson: true,
      },
    });
    for (const r of page) {
      if (audit.length >= AUDIT_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      audit.push({
        id: r.id,
        at: r.createdAt,
        action: r.action,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        severity: r.severity,
        success: r.success,
        request: pickAuditMetadata(r.metadataJson),
      });
    }
    if (truncated || page.length < AUDIT_PAGE) break;
    cursor = page[page.length - 1].id;
  }

  const feedbacks = await db.feedback.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      type: true,
      status: true,
      title: true,
      description: true,
      url: true,
      appVersion: true,
      attachments: true,
      createdAt: true,
      deletedAt: true,
    },
  });
  // Only the comments the user wrote; replies by others stay out.
  const comments = await db.feedbackComment.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      feedbackId: true,
      parentCommentId: true,
      comment: true,
      attachments: true,
      createdAt: true,
      editedAt: true,
    },
  });

  const migrationConsents = await db.migrationConsent.findMany({
    where: { userId },
    orderBy: { acceptedAt: 'asc' },
    select: {
      id: true,
      projectId: true,
      teamId: true,
      acceptedAt: true,
      ipAddress: true,
      privacyStatementVersion: true,
      riskStatementVersion: true,
      archivePolicyVersion: true,
      acceptedItems: true,
      dbAccessAuthorized: true,
    },
  });

  const json: Record<string, unknown> = {
    'profile.json': {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      avatarUrl: user.avatarUrl,
      githubUsername: user.githubUsername,
      createdAt: user.createdAt,
      lastSignInAt: user.lastLoginAt,
      twoFactorEnabledAt: user.mfaEnrolledAt,
      locale: user.locale,
      notifications: {
        signIn: user.notifySignIn,
        signInFromNewDeviceOnly: user.notifySignInNewDevice,
        teamInvites: user.notifyTeamInvite,
        browserPush: user.notifyBrowserPush,
        productNews: !!user.marketingConsentAt && !user.marketingOptOutAt,
      },
      tours: { autoStart: user.toursAutoEnabled, seen: user.toursSeen ?? [] },
    },
    'consent.json': {
      termsOfService: {
        acceptedAt: firstAttr(attrs, 'termsAcceptedAt'),
        termsVersion: firstAttr(attrs, 'termsVersion'),
        privacyNoticeVersion: firstAttr(attrs, 'privacyVersion'),
      },
      marketing: {
        consentAt: user.marketingConsentAt ?? firstAttr(attrs, 'marketingConsentAt'),
        consentSource: user.marketingConsentSource ?? firstAttr(attrs, 'marketingConsentSource'),
        optOutAt: user.marketingOptOutAt,
      },
      accountDisabledAt: user.disabledAt,
      migrationConsents,
    },
    'memberships.json': memberships.map((m) => ({
      organizationId: m.team.id,
      name: m.team.name,
      slug: m.team.slug,
      kind: m.team.kind,
      personal: m.team.personalForUserId === userId,
      role: m.role,
      joinedAt: m.createdAt,
    })),
    'billing.json': {
      note: 'Organizations you own only. Card details are held by the payment provider and are not stored by basefyio.',
      subscriptions: subscriptions.map((s) => ({
        organizationId: s.teamId,
        plan: s.plan?.displayName ?? s.plan?.name ?? null,
        status: s.status,
        currentPeriodStart: s.currentPeriodStart,
        currentPeriodEnd: s.currentPeriodEnd,
        nextBillingDate: s.nextBillingDate,
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        studentDiscountPercent: s.studentDiscountPercent,
        studentVerifiedAt: s.studentVerifiedAt,
        createdAt: s.createdAt,
      })),
      invoices: invoices.map((i) => ({
        id: i.id,
        organizationId: i.teamId,
        status: i.status,
        amountDue: i.amountDue,
        amountPaid: i.amountPaid,
        currency: i.currency,
        periodStart: i.periodStart,
        periodEnd: i.periodEnd,
        createdAt: i.createdAt,
      })),
      billingDetails: billingAccounts.map((b) => ({ organizationId: b.teamId, ...b, teamId: undefined })),
    },
    'api-tokens.json': apiTokens,
    'audit-log.json': { truncated, maxRows: AUDIT_EXPORT_MAX_ROWS, entries: audit },
    'feedback.json': {
      tickets: feedbacks.map((f) => ({ ...f, attachments: pickAttachments(f.attachments) })),
      comments: comments.map((c) => ({ ...c, attachments: pickAttachments(c.attachments) })),
    },
  };

  return { json, readme: accountExportReadme(user.email, now, truncated) };
}

export function accountExportReadme(email: string, createdAt: Date, auditTruncated: boolean): string {
  return [
    'basefyio: your account data',
    '==========================',
    '',
    `Account: ${email}`,
    `Created: ${createdAt.toISOString()}`,
    '',
    'This archive holds the personal data basefyio keeps about your account, as JSON files',
    '(GDPR Art. 15 and 20, KVKK Art. 11). Times are UTC (ISO 8601).',
    '',
    'Files',
    '-----',
    'profile.json       Your profile: id, e-mail, name, role, sign-up and last sign-in time,',
    '                   two-factor status, interface language, notification and product news',
    '                   preferences, guided tours.',
    'consent.json       When you accepted the terms of service and privacy notice (and which versions),',
    '                   your marketing consent (time and where it was given) and any withdrawal,',
    '                   whether the account was disabled, and migration consents you gave.',
    'memberships.json   The organizations you belong to and your role in each. Other members are not listed.',
    'billing.json       For organizations you own: subscription, invoice amounts and periods, and the',
    '                   billing details of your personal organization. No card data: cards are held by',
    '                   the payment provider. Invoice PDFs are on the Billing page of the dashboard.',
    'api-tokens.json    Your API tokens: name, prefix, scopes, status, created, last used, expiry.',
    '                   Token values are never stored in readable form and are not included.',
    'audit-log.json     Actions recorded with you as the actor: time, action, resource, result and the',
    '                   request (method, path, status, IP address, browser).',
    auditTruncated
      ? `                   Only the newest ${AUDIT_EXPORT_MAX_ROWS} entries are included; write to support for the rest.`
      : '                   All entries kept at the time of the export are included.',
    'feedback.json      Feedback tickets and comments you wrote.',
    '',
    'Not included',
    '------------',
    '- Passwords, authenticator secrets, session or API token values, service keys.',
    "- Other people's personal data, such as other members of your organizations.",
    '- Project data (databases, auth users, storage files). Download it per project with the',
    '  project export: open the project, then Backup & Export in the dashboard.',
    '',
    'This download link expires 7 days after the archive was made; the file is then deleted.',
    'Questions, or a request to correct or delete data: support@talyasmart.com',
    '',
  ].join('\n');
}
