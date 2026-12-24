import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MOBILE_CLIENT_HEADER, MobileClient, compareVersions, parseMobileClient } from './mobile-client';
import { MobileSettings } from './mobile-settings.service';

/** Not in Nest's HttpStatus. */
const UPGRADE_REQUIRED = 426;

/** `MOBILE_API_ENABLED` is off by default: the route then answers like one that does not exist. */
@Injectable()
export class MobileApiEnabledGuard implements CanActivate {
  constructor(private readonly settings: MobileSettings) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.settings.apiEnabled) return true;
    const req = context.switchToHttp().getRequest();
    throw new NotFoundException(`Cannot ${req.method} ${req.path}`);
  }
}

/** Reads the client header and refuses an app older than the supported minimum. Leaves `req.mobileClient`. */
@Injectable()
export class MobileClientGuard implements CanActivate {
  constructor(private readonly settings: MobileSettings) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, unknown>;
      mobileClient?: MobileClient;
    }>();
    const client = parseMobileClient(req.headers[MOBILE_CLIENT_HEADER.toLowerCase()]);
    if (!client) {
      throw new BadRequestException({
        code: 'client_header_required',
        message: `The ${MOBILE_CLIENT_HEADER} header is required, for example "ios/1.0.0 (12)".`,
      });
    }
    const minimumVersion = this.settings.minimumVersion(client.platform);
    if (compareVersions(client.version, minimumVersion) < 0) {
      throw new HttpException(
        {
          code: 'upgrade_required',
          message: 'This version of the app is no longer supported. Update the app to continue.',
          details: { platform: client.platform, minimumVersion },
        },
        UPGRADE_REQUIRED,
      );
    }
    req.mobileClient = client;
    return true;
  }
}
