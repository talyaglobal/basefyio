import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ApiKeyGuard } from './api-key.guard';
import { ProjectActivatingException, ProjectDeactivatedException } from '../project-hold';

@Injectable()
export class JwtOrApiKeyGuard implements CanActivate {
  constructor(
    private readonly jwtGuard: JwtAuthGuard,
    private readonly apiKeyGuard: ApiKeyGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    if (request.headers.authorization?.startsWith('Bearer ')) {
      try {
        const result = await this.jwtGuard.canActivate(context);
        if (result) return true;
      } catch (err) {
        // A platform API token (`bf_pat_…`) is refused with a reason: these routes take a
        // dashboard session or a project key, never an account token.
        if (err instanceof ForbiddenException) throw err;
      }
    }

    // The anon key may also arrive in the query string (an <img src> or a download link cannot set
    // headers); ApiKeyGuard accepts only the anon key there and refuses the service key.
    if (request.headers['apikey'] || typeof request.query?.apikey === 'string') {
      try {
        return await this.apiKeyGuard.canActivate(context);
      } catch (err) {
        // A valid key aimed at another project is a refusal, not a failed
        // login. Folding it into the generic 401 below would tell the caller
        // their key is wrong when it is the target that is.
        if (err instanceof ForbiddenException) throw err;
        // Nor is a project that stays closed: the key is right, and the answer says what opens it.
        if (err instanceof ProjectDeactivatedException || err instanceof ProjectActivatingException) throw err;
      }
    }

    throw new UnauthorizedException('Valid JWT or API key required');
  }
}
