import { ForbiddenException } from '@nestjs/common';

interface TeamMemberReader {
  teamMember: {
    findUnique(args: {
      where: { teamId_userId: { teamId: string; userId: string } };
    }): Promise<{ role?: string | null } | null>;
  };
}

/**
 * Creating or running an operation changes real cloud resources with the team's stored credentials, so
 * it is for an organization owner or admin, as other changes to shared resources are
 * (ProjectsService.assertOwnerOrAdmin). Unlike that helper there is no pass-through for a missing user:
 * provisioning is reached only with a user's identity, so a call without one is refused.
 */
export async function assertProvisioningManager(
  prisma: TeamMemberReader,
  teamId: string,
  userId: string | undefined,
): Promise<void> {
  if (!teamId || !userId) throw new ForbiddenException('Not a member of this team');
  const member = await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
  if (!member) throw new ForbiddenException('Not a member of this team');
  if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
    throw new ForbiddenException('Only an organization owner or admin can change this');
  }
}
