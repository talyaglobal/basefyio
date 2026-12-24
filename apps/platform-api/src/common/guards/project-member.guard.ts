import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../errors/coded';

/**
 * Binds the caller to the `:projectId` in the path. Runs after JwtOrApiKeyGuard.
 *
 * - A dashboard session (JWT, `request.user.sub`) must be a member of the project's team.
 *   Without this, any signed-in user could reach another project's routes by its UUID.
 * - A project key (`request.apiKeyPayload`) is already bound to its own project by
 *   ApiKeyGuard.assertKeyMatchesTargetProject, so it passes without a lookup.
 */
@Injectable()
export class ProjectMemberGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const projectId: unknown = request.params?.projectId;
    const userId: unknown = request.user?.sub;

    if (typeof userId === 'string' && userId) {
      if (typeof projectId !== 'string' || !projectId) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { teamId: true },
      });
      if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
      const member = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!member) throw new ForbiddenException(coded('NOT_PROJECT_TEAM_MEMBER', "Not a member of this project's team"));
      return true;
    }

    if (request.apiKeyPayload) return true;

    throw new UnauthorizedException('Valid JWT or API key required');
  }
}
