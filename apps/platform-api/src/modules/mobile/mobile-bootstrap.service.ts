import { Injectable } from '@nestjs/common';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { AuthService } from '../auth/auth.service';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { TeamsService } from '../teams/teams.service';
import type { MobileBootstrapDto } from './dto/bootstrap.dto';
import type { MobileClient } from './mobile-client';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileSettings } from './mobile-settings.service';

/** What the app needs before its first screen, in one request. */
@Injectable()
export class MobileBootstrapService {
  constructor(
    private readonly settings: MobileSettings,
    private readonly auth: AuthService,
    private readonly teams: TeamsService,
    private readonly flags: FeatureFlagsService,
    private readonly devices: MobileDevicesService,
  ) {}

  async bootstrap(user: JwtPayload, client?: MobileClient): Promise<MobileBootstrapDto> {
    // Same call as GET /auth/me: returns the account, and creates it on a first sign-in.
    const account = await this.auth.ensureUserProfile(user.sub, user.email, {
      givenName: user.given_name,
      familyName: user.family_name,
      name: user.name,
    });
    const [teams, features] = await Promise.all([
      this.teams.findAllForUser(account.id),
      this.flags.forUser(account.id),
      this.devices.seen(account.id, user.sid, client?.version),
    ]);
    return {
      minimumVersions: {
        ios: this.settings.minimumVersion('ios'),
        android: this.settings.minimumVersion('android'),
      },
      features: { ...features },
      user: {
        id: account.id,
        email: account.email,
        name: [account.firstName, account.lastName].filter(Boolean).join(' ') || null,
        locale: account.locale ?? null,
        isRoot: account.role === 'ROOT',
      },
      teams: teams.map((t) => ({ id: t.id, name: t.name, role: t.role })),
    };
  }
}
