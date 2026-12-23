import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../api-tokens/scopes.guard';
import { Scopes } from '../../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../../common/decorators/current-user.decorator';
import { ProjectBranchService } from './project-branch.service';
import { CreatePreviewBranchDto } from './dto/create-preview-branch.dto';
import { ResetPreviewBranchDto } from './dto/reset-preview-branch.dto';

/** Preview branches of a project: child projects populated from the parent's database. */
@Controller('projects/:id/branches')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class ProjectBranchesController {
  constructor(private readonly branches: ProjectBranchService) {}

  @Post()
  @Scopes('projects:write')
  async create(
    @Param('id') id: string,
    @Body() dto: CreatePreviewBranchDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.branches.createPreviewBranch(id, user.sub, dto);
  }

  @Get()
  @Scopes('projects:read')
  async list(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.branches.listPreviewBranches(id, user.sub);
  }

  /** Read-only schema comparison of a branch with its parent (#178). */
  @Get(':branchId/schema-diff')
  @Scopes('projects:read')
  async schemaDiff(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.branches.schemaDiff(id, branchId, user.sub);
  }

  /** Recreate a branch from its parent; the old one goes to the trash. Body: { confirm: <branch name> }. */
  @Post(':branchId/reset')
  @Scopes('projects:write')
  async reset(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @Body() dto: ResetPreviewBranchDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.branches.resetPreviewBranch(id, branchId, user.sub, dto.confirm);
  }

  /** Set a branch whose setup failed up again under the same name and data mode (#297). */
  @Post(':branchId/retry')
  @Scopes('projects:write')
  async retry(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.branches.retryPreviewBranch(id, branchId, user.sub);
  }

  @Delete(':branchId')
  @Scopes('projects:write')
  async remove(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.branches.deletePreviewBranch(id, branchId, user.sub);
  }
}
