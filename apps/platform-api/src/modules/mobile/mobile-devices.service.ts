import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import type { MobileLogin } from '../auth/auth.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import type { MobileDeviceDetailsDto } from './dto/auth.dto';
import type { MobileDeviceDto, RegisterPushTokenDto } from './dto/device.dto';
import type { MobilePlatform } from './mobile-client';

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
    const { userId, sessionId } = login;
    const known = details.id
      ? await this.prisma.device.findFirst({ where: { id: details.id, userId }, include: { user: { select: { email: true } } } })
      : null;
    const now = new Date();
    const data = {
      platform: login.platform,
      name: login.deviceName,
      model: details.model ?? null,
      osVersion: details.osVersion ?? null,
      appVersion: login.appVersion,
      locale: details.locale ?? null,
      timezone: details.timezone ?? null,
      sessionId,
      lastSeenAt: now,
      revokedAt: null,
    };
    const { id } = known
      ? await this.prisma.device.update({ where: { id: known.id }, data })
      : await this.prisma.device.create({ data: { userId, ...data } });

    if (sessionId) {
      // The same browser gave this session before: the app was reinstalled and forgot its id. One session, one entry.
      await this.prisma.device.updateMany({
        where: { userId, sessionId, revokedAt: null, id: { not: id } },
        data: { revokedAt: now, pushToken: null, pushEnvironment: null },
      });
    }
    if (known?.sessionId && known.sessionId !== sessionId) {
      // The session this device had before. Not awaited: the sign-in does not depend on it.
      this.keycloak.endPlatformOfflineSession(userId, known.sessionId, known.user.email).catch((err) => {
        this.logger.warn(`Could not end the former session of device ${id}: ${err?.message ?? err}`);
      });
    }
    return id;
  }

  async list(userId: string): Promise<MobileDeviceDto[]> {
    const rows = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      take: 100,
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
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.device.updateMany({
        where: { id, userId, revokedAt: null },
        data: {
          pushToken,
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
        await tx.device.updateMany({ where: { pushToken, id: { not: id } }, data: { pushToken: null, pushEnvironment: null } });
      }
    });
  }

  /** Signs a device out: its session first, so a device that is still signed in never disappears from the list. */
  async revoke(user: JwtPayload, id: string): Promise<{ sessionEnded: boolean }> {
    const device = await this.prisma.device.findFirst({ where: { id, userId: user.sub, revokedAt: null } });
    if (!device) throw this.notFound();
    if (device.sessionId) {
      try {
        await this.keycloak.endPlatformOfflineSession(user.sub, device.sessionId, user.email);
      } catch (err: any) {
        this.logger.error(`Could not end the session of device ${id}: ${err?.message ?? err}`);
        throw new ServiceUnavailableException({
          code: 'unavailable',
          message: 'The device could not be signed out right now. Try again in a moment.',
        });
      }
    }
    await this.prisma.device.updateMany({
      where: { id, userId: user.sub },
      data: { revokedAt: new Date(), pushToken: null, pushEnvironment: null },
    });
    return { sessionEnded: !!device.sessionId };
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
