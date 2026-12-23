import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_VERSION_RE, MobilePlatform } from './mobile-client';

/** The server settings of the mobile surface (config/configuration.ts, `mobile`). */
@Injectable()
export class MobileSettings {
  private readonly logger = new Logger(MobileSettings.name);
  private readonly warned = new Set<string>();

  constructor(private readonly config: ConfigService) {}

  get apiEnabled(): boolean {
    return this.config.get<boolean>('mobile.apiEnabled') === true;
  }

  /** A minimum that is not x.y.z is ignored (and logged once): a typo must not lock every app out. */
  minimumVersion(platform: MobilePlatform): string {
    const raw = this.config.get<string>(platform === 'ios' ? 'mobile.minVersionIos' : 'mobile.minVersionAndroid') || '0.0.0';
    if (APP_VERSION_RE.test(raw)) return raw;
    if (!this.warned.has(platform)) {
      this.warned.add(platform);
      this.logger.warn(`The minimum ${platform} app version is not x.y.z and is ignored`);
    }
    return '0.0.0';
  }
}
