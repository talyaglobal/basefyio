import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { coded } from '../../common/errors/coded';

@Injectable()
export class FoldersTagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeEventsService,
  ) {}

  private async teamMemberUserIds(teamId: string): Promise<string[]> {
    const members = await this.prisma.teamMember.findMany({
      where: { teamId },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  private async assertTeamMember(teamId: string, userId: string) {
    // The id arrives from a query string or a body: Express (qs) turns `?teamId[not]=x` into an
    // object, and an object here is a Prisma operator (SEC-1218-12). Only a string is an id.
    if (typeof teamId !== 'string' || !teamId) throw new BadRequestException('teamId is required');
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!member) throw new ForbiddenException('Not a team member');
  }

  /**
   * The only fields a rename may write. The body is a free-form object and was handed to Prisma as
   * `data`, so a key such as `team` was a nested write on the team, its members, its plan and its
   * projects (SEC-1218-10). Names and colours are plain short strings, nothing else gets through.
   */
  private cleanPatch(data: unknown): { name?: string; color?: string } {
    const out: { name?: string; color?: string } = {};
    const src = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    for (const key of Object.keys(src)) {
      if (key !== 'name' && key !== 'color') throw new BadRequestException(`Unknown field "${key.slice(0, 40)}"`);
    }
    if (src.name !== undefined) {
      if (typeof src.name !== 'string' || !src.name.trim() || src.name.length > 100) {
        throw new BadRequestException(coded('FOLDER_NAME_INVALID', 'name must be a non-empty text of at most 100 characters'));
      }
      out.name = src.name.trim();
    }
    if (src.color !== undefined) {
      if (typeof src.color !== 'string' || src.color.length > 32) {
        throw new BadRequestException('color must be a text of at most 32 characters');
      }
      out.color = src.color;
    }
    return out;
  }

  // ── Folders ──────────────────────────────────────────────

  async listFolders(teamId: string, userId: string) {
    await this.assertTeamMember(teamId, userId);
    return this.prisma.projectFolder.findMany({
      where: { teamId },
      include: { _count: { select: { projects: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async createFolder(
    teamId: string,
    userId: string,
    name: string,
    color = '#6366f1',
  ) {
    await this.assertTeamMember(teamId, userId);
    if (typeof color !== 'string' || color.length > 32) throw new BadRequestException('color must be a text of at most 32 characters');
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean) throw new BadRequestException(coded('FOLDER_NAME_REQUIRED', 'Folder name is required'));
    if (clean.length > 100) throw new BadRequestException(coded('FOLDER_NAME_INVALID', 'name must be a non-empty text of at most 100 characters'));
    // A second request with the same name (a double click) is refused rather than
    // creating a twin. Older twins stay, so this is a check and not a unique index.
    const twin = await this.prisma.projectFolder.findFirst({
      where: { teamId, name: { equals: clean, mode: 'insensitive' } },
      select: { id: true },
    });
    if (twin) throw new ConflictException(coded('FOLDER_EXISTS', `A folder named "${clean}" already exists`, { name: clean }));
    const folder = await this.prisma.projectFolder.create({
      data: { name: clean, color, teamId },
    });
    const memberIds = await this.teamMemberUserIds(teamId);
    await this.realtime.publish({
      entityType: 'project_folder',
      action: 'created',
      entityId: folder.id,
      actorUserId: userId,
      teamId,
      userIds: memberIds,
      payload: { name: folder.name, color: folder.color },
    });
    return folder;
  }

  async updateFolder(
    id: string,
    userId: string,
    data: { name?: string; color?: string },
  ) {
    const folder = await this.prisma.projectFolder.findUnique({ where: { id } });
    if (!folder) throw new NotFoundException(coded('FOLDER_NOT_FOUND', 'Folder not found'));
    await this.assertTeamMember(folder.teamId, userId);
    const updated = await this.prisma.projectFolder.update({ where: { id }, data: this.cleanPatch(data) });
    const memberIds = await this.teamMemberUserIds(folder.teamId);
    await this.realtime.publish({
      entityType: 'project_folder',
      action: 'updated',
      entityId: id,
      actorUserId: userId,
      teamId: folder.teamId,
      userIds: memberIds,
      payload: { name: updated.name, color: updated.color },
    });
    return updated;
  }

  async deleteFolder(id: string, userId: string) {
    const folder = await this.prisma.projectFolder.findUnique({ where: { id } });
    if (!folder) throw new NotFoundException(coded('FOLDER_NOT_FOUND', 'Folder not found'));
    await this.assertTeamMember(folder.teamId, userId);
    await this.prisma.projectFolder.delete({ where: { id } });
    const memberIds = await this.teamMemberUserIds(folder.teamId);
    await this.realtime.publish({
      entityType: 'project_folder',
      action: 'deleted',
      entityId: id,
      actorUserId: userId,
      teamId: folder.teamId,
      userIds: memberIds,
      payload: { name: folder.name },
    });
    return { success: true };
  }

  // ── Tags ─────────────────────────────────────────────────

  async listTags(teamId: string, userId: string) {
    await this.assertTeamMember(teamId, userId);
    return this.prisma.projectTag.findMany({
      where: { teamId },
      include: { _count: { select: { assignments: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async createTag(
    teamId: string,
    userId: string,
    name: string,
    color = '#8b5cf6',
  ) {
    await this.assertTeamMember(teamId, userId);
    if (typeof name !== 'string' || !name.trim() || name.length > 100) {
      throw new BadRequestException(coded('FOLDER_NAME_INVALID', 'name must be a non-empty text of at most 100 characters'));
    }
    if (typeof color !== 'string' || color.length > 32) throw new BadRequestException('color must be a text of at most 32 characters');
    // Trimmed as a rename does it: "web " would otherwise be a second tag beside "web".
    const clean = name.trim();
    const tag = await this.prisma.projectTag.upsert({
      where: { teamId_name: { teamId, name: clean } },
      update: {},
      create: { name: clean, color, teamId },
    });
    const memberIds = await this.teamMemberUserIds(teamId);
    await this.realtime.publish({
      entityType: 'project_tag',
      action: 'created',
      entityId: tag.id,
      actorUserId: userId,
      teamId,
      userIds: memberIds,
      payload: { name: tag.name, color: tag.color },
    });
    return tag;
  }

  async updateTag(
    id: string,
    userId: string,
    data: { name?: string; color?: string },
  ) {
    const tag = await this.prisma.projectTag.findUnique({ where: { id } });
    if (!tag) throw new NotFoundException(coded('TAG_NOT_FOUND', 'Tag not found'));
    await this.assertTeamMember(tag.teamId, userId);
    const updated = await this.prisma.projectTag.update({ where: { id }, data: this.cleanPatch(data) });
    const memberIds = await this.teamMemberUserIds(tag.teamId);
    await this.realtime.publish({
      entityType: 'project_tag',
      action: 'updated',
      entityId: id,
      actorUserId: userId,
      teamId: tag.teamId,
      userIds: memberIds,
      payload: { name: updated.name, color: updated.color },
    });
    return updated;
  }

  async deleteTag(id: string, userId: string) {
    const tag = await this.prisma.projectTag.findUnique({ where: { id } });
    if (!tag) throw new NotFoundException(coded('TAG_NOT_FOUND', 'Tag not found'));
    await this.assertTeamMember(tag.teamId, userId);
    await this.prisma.projectTag.delete({ where: { id } });
    const memberIds = await this.teamMemberUserIds(tag.teamId);
    await this.realtime.publish({
      entityType: 'project_tag',
      action: 'deleted',
      entityId: id,
      actorUserId: userId,
      teamId: tag.teamId,
      userIds: memberIds,
      payload: { name: tag.name },
    });
    return { success: true };
  }
}
