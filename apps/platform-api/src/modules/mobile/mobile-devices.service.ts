import { createHash } from 'crypto';
import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { getDisplayName } from '../../common/utils/display-name';
import { PrismaService } from '../../prisma/prisma.service';
import type { MobileLogin } from '../auth/mobile-login.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { EmailService } from '../email/email.service';
import type { MobileDeviceDetailsDto } from './dto/auth.dto';
import type { MobileDeviceDto, RegisterPushTokenDto } from './dto/device.dto';
import type { MobilePlatform } from './mobile-client';

/** Signed-in devices per user. One more signs the longest unused one out. */
export const MAX_DEVICES = 50;

const NO_PUSH = { pushToken: null, pushTokenHash: null, pushEnvironment: null };

/** The devices signed in to the mobile app. Every query is bound to the asking user. */
@Injectable()
export class MobileDevicesService {
  private readonly logger = new Logger(MobileDevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
    private readonly email: EmailService,
  ) {}

  /**
   * The sign-in notice for a device seen for the first time. Same mail and same preferences as a sign-in to the
   * dashboard; a new device counts for both of them. Never throws.
   */
  async announce(login: MobileLogin, ipAddress?: string): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: login.userId },
        select: { email: true, firstName: true, lastName: true, notifySignIn: true, notifySignInNewDevice: true, locale: true },
      });
      if (!user?.email || !(user.notifySignIn || user.notifySignInNewDevice)) return;
      const system = login.platform === 'ios' ? 'iOS' : 'Android';
      const device = `${login.deviceName} (${system}, basefyio ${login.appVersion})`;
      await this.email.sendSignInNotification(user.email, getDisplayName(user), { ipAddress, userAgent: device }, { userLocale: user.locale });
    } catch (err: any) {
      this.logger.warn(`Could not send the sign-in notice for a new device of user ${login.userId}: ${err?.message ?? err}`);
    }
  }

  /**
   * Called at the end of a sign-in. `id`: the earlier one when this device was known. An entry never loses the id of a
   * session that still lives: when the former session of a known device cannot be ended, that entry stays as it is and
   * this sign-in gets one of its own. `isNew`: the app named no device of this user.
   */
  async register(login: MobileLogin, details: MobileDeviceDetailsDto = {}): Promise<{ id: string; isNew: boolean }> {
    const { userId, keycloakUserId, sessionId } = login;
    const known = details.id ? await this.prisma.device.findFirst({ where: { id: details.id, userId } }) : null;
    const data = {
      platform: login.platform,
      name: login.deviceName,
      model: details.model ?? null,
      osVersion: details.osVersion ?? null,
      appVersion: login.appVersion,
      locale: details.locale ?? null,
      timezone: details.timezone ?? null,
      keycloakUserId,
      sessionId,
      lastSeenAt: new Date(),
      revokedAt: null,
    };
    let id: string | undefined;
    if (known && (known.revokedAt || (await this.endFormer(known)))) {
      // Not when another sign-in on this device took the entry meanwhile.
      const { count } = await this.prisma.device.updateMany({ where: { id: known.id, userId, sessionId: known.sessionId }, data });
      if (count) id = known.id;
    }
    id ??= (await this.prisma.device.create({ data: { userId, ...data } })).id;

    // Not awaited: the sign-in does not depend on it.
    this.retireOldest(userId).catch((err) => {
      this.logger.warn(`Could not sign out the oldest devices of user ${userId}: ${err?.message ?? err}`);
    });
    return { id, isNew: !known };
  }

  private async endFormer(device: { id: string; keycloakUserId: string; sessionId: string }): Promise<boolean> {
    try {
      await this.keycloak.endPlatformOfflineSession(device.keycloakUserId, device.sessionId);
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not end the former session of device ${device.id}; it stays listed beside the new one: ${err?.message ?? err}`);
      return false;
    }
  }

  /** Signs out what is over the limit, the longest unused first. One that fails stays listed until the next sign-in tries again. */
  private async retireOldest(userId: string): Promise<void> {
    const over = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_DEVICES,
    });
    for (const device of over) {
      await this.end(device).catch((err) => {
        this.logger.warn(`Could not sign out device ${device.id}, one over the limit: ${err?.message ?? err}`);
      });
    }
  }

  /** Every one, also what is over MAX_DEVICES for a moment: a device that is signed in is never hidden. */
  async list(userId: string): Promise<MobileDeviceDto[]> {
    const rows = await this.prisma.device.findMany({ where: { userId, revokedAt: null }, orderBy: { lastSeenAt: 'desc' } });
    return rows.map((d) => ({
      id: d.id,
      platform: d.platform as MobilePlatform,
      name: d.name,
      model: d.model,
      osVersion: d.osVersion,
      appVersion: d.appVersion,
      pushEnabled: !!d.pushToken,
      lastSeenAt: d.lastSeenAt.toISOString(),
      createdAt: d.createdAt.toISOString(),
    }));
  }

  async setPushToken(userId: string, id: string, dto: RegisterPushTokenDto, appVersion?: string): Promise<void> {
    const { pushToken, pushEnvironment, locale, timezone } = dto;
    const pushTokenHash = pushToken ? createHash('sha256').update(pushToken).digest('hex') : null;
    await this.prisma.$transaction(async (tx) => {
      // A token names one installation. Whoever used the app on it before must not get this user's notifications,
      // nor this user theirs. The database refuses a second row with it (devices_live_push_token_excl); the lock lets
      // two registrations of one token follow each other instead of one of them failing.
      if (pushTokenHash) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${pushTokenHash}, 0))`;
        // Every row this touches, in one order: two devices that swap their tokens would each hold the row the other needs.
        await tx.$executeRaw`SELECT id FROM devices WHERE push_token_hash = ${pushTokenHash} OR (id = ${id} AND user_id = ${userId}) ORDER BY id FOR UPDATE`;
        await tx.device.updateMany({ where: { pushTokenHash, id: { not: id } }, data: NO_PUSH });
      }
      const { count } = await tx.device.updateMany({
        where: { id, userId, revokedAt: null },
        data: {
          pushToken,
          pushTokenHash,
          pushEnvironment: pushToken ? (pushEnvironment ?? null) : null,
          lastSeenAt: new Date(),
          ...(locale ? { locale } : {}),
          ...(timezone ? { timezone } : {}),
          ...(appVersion ? { appVersion } : {}),
        },
      });
      // Rolls the step above back as well: a device that is not signed in takes nothing from another.
      if (!count) throw this.notFound();
    });
  }

  /** Signs a device out. */
  async revoke(user: JwtPayload, id: string): Promise<{ sessionEnded: boolean }> {
    const device = await this.prisma.device.findFirst({ where: { id, userId: user.sub, revokedAt: null } });
    if (!device) throw this.notFound();
    try {
      return { sessionEnded: await this.end(device) };
    } catch (err: any) {
      this.logger.error(`Could not end the session of device ${id}: ${err?.message ?? err}`);
      throw new ServiceUnavailableException({
        code: 'unavailable',
        message: 'The device could not be signed out right now. Try again in a moment.',
      });
    }
  }

  /** The session first, so a device that is still signed in never disappears from the list. */
  private async end(device: { id: string; keycloakUserId: string; sessionId: string }): Promise<boolean> {
    const ended = await this.keycloak.endPlatformOfflineSession(device.keycloakUserId, device.sessionId);
    // Not when the device has signed in again meanwhile.
    await this.prisma.device.updateMany({
      where: { id: device.id, sessionId: device.sessionId },
      data: { revokedAt: new Date(), ...NO_PUSH },
    });
    return ended;
  }

  /** Best effort: an app start must not fail on this. */
  async seen(userId: string, sessionId: string | undefined, appVersion: string | undefined): Promise<void> {
    if (!sessionId) return;
    try {
      await this.prisma.device.updateMany({
        where: { userId, sessionId, revokedAt: null },
        data: { lastSeenAt: new Date(), ...(appVersion ? { appVersion } : {}) },
      });
    } catch (err: any) {
      this.logger.warn(`Could not update when a device was last seen: ${err?.message ?? err}`);
    }
  }

  private notFound() {
    return new NotFoundException({ code: 'device_not_found', message: 'This device is not signed in any more.' });
  }
}
