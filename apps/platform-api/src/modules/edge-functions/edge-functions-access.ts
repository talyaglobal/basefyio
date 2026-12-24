import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { roleAllows } from '../teams/role-permissions';
import { coded } from '../../common/errors/coded';

/**
 * Who may do what with a project's functions and function secrets.
 *
 *  - read (list functions, versions, secret names and digests): any member of the project's team
 *  - manage (deploy, change, delete, set or remove secrets): the team's credentials permission
 *    (`canResetDbPassword`, as for S3 keys), because deployed code receives the project's service key
 *    and every secret of the project
 *
 * Platform tokens reach this with `req.user.sub` set to the token's owner; JwtOrPlatformTokenGuard has
 * already confined the token to its team.
 */
export async function functionsAccess(
  prisma: PrismaService,
  projectId: string,
  userId: string | undefined,
  manage: boolean,
): Promise<{ projectId: string; teamId: string }> {
  if (!userId) throw new ForbiddenException(coded('FUNCTION_MEMBER_REQUIRED', 'A signed-in team member is required.'));
  const project = await prisma.project.findFirst({
    where: { id: projectId, status: { not: 'DELETED' } },
    select: { id: true, teamId: true },
  });
  if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
  const member = project.teamId
    ? await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } } })
    : null;
  if (!member) throw new ForbiddenException(coded('NOT_PROJECT_TEAM_MEMBER', "Not a member of this project's team"));
  if (manage && !(await roleAllows(prisma, project.teamId, member.role, 'canResetDbPassword'))) {
    throw new ForbiddenException(coded('FUNCTION_ROLE', 'Your role cannot change this project\'s functions or secrets (it needs the "Reset database password" permission).'));
  }
  return { projectId: project.id, teamId: project.teamId };
}
