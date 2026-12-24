import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { ProjectAuthConfigService } from './project-auth-config.service';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { coded } from '../../common/errors/coded';

/** Keycloak's credential type for a passkey registered through the passwordless policy. */
export const PASSKEY_CREDENTIAL_TYPE = 'webauthn-passwordless';

export interface PasskeySummary {
  id: string;
  label: string | null;
  createdAt: string | null;
}

/**
 * Per-project passkeys (WebAuthn passwordless). Off by default. Passkeys are registered and
 * used on the project realm's hosted login page, so they belong to the Keycloak hostname
 * (the relying party), not to the customer's own domain.
 */
@Injectable()
export class ProjectPasskeyService {
  private readonly logger = new Logger(ProjectPasskeyService.name);

  constructor(
    private readonly keycloak: KeycloakAdminService,
    private readonly authConfig: ProjectAuthConfigService,
    private readonly sdkAuth: ProjectSdkAuthService,
  ) {}

  async isEnabled(projectId: string): Promise<boolean> {
    const cfg = (await this.authConfig.getRaw(projectId)) as { passkeyEnabled?: boolean };
    return cfg?.passkeyEnabled === true;
  }

  async assertEnabled(projectId: string): Promise<void> {
    if (!(await this.isEnabled(projectId))) {
      throw new BadRequestException('Passkeys are off for this project. The project owner can turn them on in Auth settings.');
    }
  }

  /**
   * Applies a `passkeyEnabled` change to the realm BEFORE the setting is stored, so a realm
   * that refused the change never ends up with a flag saying otherwise. Turning it on again
   * re-runs the (idempotent) realm setup, which repairs a half-applied earlier attempt.
   * Turning it off only reads a realm whose browser flow is not the passkey flow (nothing is
   * written), and also cleans up a realm left on by a save whose flag write failed.
   */
  async applySwitch(
    project: { id: string; name?: string | null; keycloakRealm?: string | null },
    value: unknown,
  ): Promise<void> {
    if (typeof value !== 'boolean') throw new BadRequestException('passkeyEnabled must be a boolean');
    const realm = project.keycloakRealm;
    if (!realm) throw new BadRequestException(coded('PASSKEY_REALM_MISSING', 'This project has no sign-in realm yet'));
    try {
      if (value) await this.keycloak.enablePasskeys(realm, project.name || 'basefyio');
      else await this.keycloak.disablePasskeys(realm);
    } catch (err: any) {
      const reason = err?.response?.data?.errorMessage || err?.response?.data?.error || err?.message || String(err);
      this.logger.error(`Passkeys could not be turned ${value ? 'on' : 'off'} for realm "${realm}": ${reason}`);
      throw new ServiceUnavailableException(
        coded(
          'PASSKEYS_CHANGE_FAILED',
          `Passkeys could not be turned ${value ? 'on' : 'off'}: the sign-in service refused the change (${String(reason).slice(0, 200)}). Nothing was saved; try again.`,
          { state: value ? 'on' : 'off', reason: String(reason).slice(0, 200) },
        ),
      );
    }
  }

  /**
   * Marks the signed-in user to register a passkey at their next hosted-login sign-in and
   * returns that sign-in URL. The redirect is checked before the user is touched.
   */
  async beginRegistration(
    projectId: string,
    user: { userId: string; email?: string },
    opts: { redirectTo?: string; appState?: string },
  ) {
    await this.assertEnabled(projectId);
    const result = await this.sdkAuth.getOAuthRedirectUrl(projectId, 'passkey', opts.redirectTo, {
      appState: opts.appState,
      loginHint: user.email,
    });
    const project = await this.sdkAuth.getProject(projectId);
    await this.keycloak.setUserRequiredAction(
      project.keycloakRealm,
      user.userId,
      KeycloakAdminService.PASSKEY_REQUIRED_ACTION,
      true,
    );
    return result;
  }

  async list(projectId: string, userId: string): Promise<PasskeySummary[]> {
    const project = await this.sdkAuth.getProject(projectId);
    const creds = await this.keycloak.getUserCredentials(project.keycloakRealm, userId);
    return creds
      .filter((c) => c.type === PASSKEY_CREDENTIAL_TYPE)
      .map((c) => ({
        id: c.id as string,
        label: c.userLabel ?? null,
        createdAt: typeof c.createdDate === 'number' ? new Date(c.createdDate).toISOString() : null,
      }));
  }

  /** Removes one of the user's own passkeys; any other credential id is a 404. */
  async remove(projectId: string, userId: string, credentialId: string) {
    const project = await this.sdkAuth.getProject(projectId);
    const creds = await this.keycloak.getUserCredentials(project.keycloakRealm, userId);
    const match = creds.find((c) => c.id === credentialId && c.type === PASSKEY_CREDENTIAL_TYPE);
    if (!match) throw new NotFoundException(coded('PASSKEY_NOT_FOUND', 'Passkey not found'));
    await this.keycloak.removeUserCredential(project.keycloakRealm, userId, credentialId);
    return { removed: true, id: credentialId };
  }
}
