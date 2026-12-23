import type { PrismaService } from '../../prisma/prisma.service';

/**
 * The team a person works in when a request names none: the one they last chose while they still belong to it, else the
 * first they joined, else null. `user.activeTeamId` alone is not enough: it can name a team they were removed from.
 */
export async function activeTeamOf(prisma: Pick<PrismaService, 'user' | 'teamMember'>, userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { activeTeamId: true } });
  if (user?.activeTeamId) {
    const member = await prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: user.activeTeamId, userId } },
      select: { teamId: true },
    });
    if (member) return member.teamId;
  }
  const first = await prisma.teamMember.findFirst({ where: { userId }, select: { teamId: true }, orderBy: { createdAt: 'asc' } });
  return first?.teamId ?? null;
}
