import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../../common/errors/coded';

/** How many past runs the editor's History list shows. */
export const SQL_HISTORY_LIMIT = 50;
/** A project keeps at most this many saved queries. */
export const SQL_SAVED_QUERIES_MAX = 500;

/**
 * The SQL editor's own records (#41): the caller's query history, read from the
 * audit log every run already writes, and the project's saved queries. Nothing
 * here touches the project database.
 */
@Injectable()
export class SqlWorkbenchService {
  constructor(private readonly prisma: PrismaService) {}

  /** The project, if the user is on its team; otherwise the same 404 as a missing project. */
  private async projectFor(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { in: ['ACTIVE', 'PAUSED'] } },
      select: { id: true, teamId: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    return project;
  }

  /**
   * The caller's own recent runs on this project, newest first. Only this user's
   * rows: a teammate's queries and API-key (`sdk`) calls are not part of it.
   */
  async history(projectId: string, userId: string) {
    await this.projectFor(projectId, userId);
    return this.prisma.sqlAuditLog.findMany({
      where: { projectId, userId },
      orderBy: { createdAt: 'desc' },
      take: SQL_HISTORY_LIMIT,
      select: { id: true, query: true, rowCount: true, duration: true, error: true, createdAt: true },
    });
  }

  async listSaved(projectId: string, userId: string) {
    await this.projectFor(projectId, userId);
    return this.prisma.sqlSavedQuery.findMany({
      where: { projectId },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      take: SQL_SAVED_QUERIES_MAX,
    });
  }

  async createSaved(projectId: string, userId: string, name: string, query: string) {
    this.checkInput(name, query);
    await this.projectFor(projectId, userId);
    const count = await this.prisma.sqlSavedQuery.count({ where: { projectId } });
    if (count >= SQL_SAVED_QUERIES_MAX) {
      throw new BadRequestException(
        coded('SQL_SAVED_QUERY_LIMIT', `This project already has ${SQL_SAVED_QUERIES_MAX} saved queries. Delete some before saving more.`, { max: SQL_SAVED_QUERIES_MAX }),
      );
    }
    return this.prisma.sqlSavedQuery.create({
      data: { projectId, createdBy: userId, name: name.trim(), query },
    });
  }

  private checkInput(name: string, query: string) {
    if (!name?.trim()) throw new BadRequestException(coded('SQL_SAVED_QUERY_NAME_REQUIRED', 'Give the saved query a name.'));
    if (!query?.trim()) throw new BadRequestException(coded('SQL_SAVED_QUERY_EMPTY', 'A saved query needs some SQL.'));
  }

  /** A saved query is found through its project, so an id from another project is a 404. */
  private async savedIn(projectId: string, id: string) {
    const row = await this.prisma.sqlSavedQuery.findFirst({ where: { id, projectId } });
    if (!row) throw new NotFoundException(coded('SAVED_QUERY_NOT_FOUND', 'Saved query not found'));
    return row;
  }

  async updateSaved(projectId: string, userId: string, id: string, name: string, query: string) {
    this.checkInput(name, query);
    await this.projectFor(projectId, userId);
    await this.savedIn(projectId, id);
    return this.prisma.sqlSavedQuery.update({
      where: { id },
      data: { name: name.trim(), query },
    });
  }

  async deleteSaved(projectId: string, userId: string, id: string) {
    await this.projectFor(projectId, userId);
    await this.savedIn(projectId, id);
    await this.prisma.sqlSavedQuery.delete({ where: { id } });
    return { deleted: true };
  }
}
