import { createHash } from 'crypto';
import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import type { MobileLogin } from '../auth/mobile-login.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import type { MobileDeviceDetailsDto } from './dto/auth.dto';
import type { MobileDeviceDto, RegisterPushTokenDto } from './dto/device.dto';
import type { MobilePlatform } from './mobile-client';

/** Signed-in devices per user. One more signs the longest unused one out, so the list is always complete. */
export const MAX_DEVICES = 50;

const NO_PUSH = { pushToken: null, pushTokenHash: null, pushEnvironment: null };

/** The devices signed in to the mobile app. Every query is bound to the asking user. */
@Injectable()
export class MobileDevicesService {
  private readonly logger = new Logger(MobileDevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
  ) {}

  /** Called at the end of a sign-in. Returns the device id: the earlier one when this device was known. */
  async register(login: MobileLogin, details: MobileDeviceDetailsDto = {}): Promise<string> {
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
    const { id } = known
      ? await this.prisma.device.update({ where: { id: known.id }, data })
      : await this.prisma.device.create({ data: { userId, ...data } });

    // Neither is awaited: the sign-in does not depend on it.
    if (known && !known.revokedAt) {
      this.keycloak.endPlatformOfflineSession(known.keycloakUserId, known.sessionId).catch((err) => {
        this.logger.warn(`Could not end the former session of device ${id}: ${err?.message ?? err}`);
      });
    }
    this.retireOldest(userId).catch((err) => {
      this.logger.warn(`Could not sign out the oldest devices of user ${userId}: ${err?.message ?? err}`);
    });
    return id;
  }

  /** Signs out what is over the limit, the longest unused first. */
  private async retireOldest(userId: string): Promise<void> {
    const over = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_DEVICES,
    });
    for (const device of over) await this.end(device);
  }

  async list(userId: string): Promise<MobileDeviceDto[]> {
    const rows = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      take: MAX_DEVICES,
    });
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
      if (!count) throw this.notFound();
      // A token names one installation. Whoever used the app on it before must not get this user's notifications,
      // nor this user theirs.
      if (pushToken) {
        await tx.device.updateMany({ where: { pushTokenHash, id: { not: id } }, data: NO_PUSH });
      }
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
