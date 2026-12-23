import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ProjectsService } from '../projects/projects.service';
import { MobileProjectDetailDto, MobileProjectDto, MobileProjectListDto } from './dto/project.dto';
import { OptionalTeamQueryDto } from './dto/team-query.dto';
import { MobileApi } from './mobile-api.decorator';
import { MobileApiEnabledGuard, MobileClientGuard } from './mobile.guards';

type ProjectRow = Omit<MobileProjectDto, 'createdAt' | 'updatedAt' | 'teamId'> & { createdAt: Date; updatedAt: Date };

/** Named fields only: what the web routes return beyond them (hosts, keys, integrations) stays out of the contract. */
const toProject = (p: ProjectRow, teamId: string): MobileProjectDto => ({
  id: p.id,
  name: p.name,
  slug: p.slug,
  description: p.description ?? null,
  teamId,
  status: p.status,
  databaseType: p.databaseType,
  parentProjectId: p.parentProjectId ?? null,
  branchName: p.branchName ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

/** The same service calls as GET /api/projects, /api/projects/all and /api/projects/:id, so the same access rules. */
@ApiTags('Projects')
@Controller('mobile/v1/projects')
@UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard)
@MobileApi()
export class MobileProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @ApiOperation({ summary: 'Projects, newest first', description: 'Without the deactivated ones and those in the trash.' })
  @ApiOkResponse({ type: MobileProjectListDto })
  async listProjects(@Query() query: OptionalTeamQueryDto, @CurrentUser() user: JwtPayload): Promise<MobileProjectListDto> {
    // Sizes are left out: measuring every database takes seconds on a large account.
    const { teamId } = query;
    const rows = teamId
      ? await this.projects.findAll(teamId, user.sub, { sizes: false })
      : await this.projects.findAllForUser(user.sub, { sizes: false });
    return { projects: rows.map((p) => toProject(p, teamId ?? (p as { teamId?: string }).teamId!)) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One project', description: '`setup` is there only while the project is being set up, or after that failed.' })
  @ApiOkResponse({ type: MobileProjectDetailDto })
  async getProject(@Param('id') id: string, @CurrentUser() user: JwtPayload): Promise<MobileProjectDetailDto> {
    const p = await this.projects.findOne(id, user.sub);
    return {
      ...toProject(p, p.teamId),
      region: p.region,
      canManage: p.canManage,
      lastImportAt: p.lastImportAt?.toISOString() ?? null,
      ...(p.provisioning
        ? { setup: { error: p.provisioning.error, steps: p.provisioning.steps.map(({ key, label, state }) => ({ key, label, state })) } }
        : {}),
    };
  }
}
