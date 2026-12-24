import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Delete,
  Put,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { FeedbackService } from './feedback.service';
import { FeedbackAttachmentDto } from './feedback-attachment.dto';
import { FeedbackStatus, FeedbackType } from '@prisma/client';
import { coded } from '../../common/errors/coded';

class CreateFeedbackDto {
  @IsString()
  @IsNotEmpty()
  url: string;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsEnum(FeedbackType)
  @IsOptional()
  type?: FeedbackType;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => FeedbackAttachmentDto)
  attachments?: FeedbackAttachmentDto[];

  @IsString()
  @IsOptional()
  appVersion?: string;
}

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1' ? true : value === false || value === 'false' || value === '0' ? false : value;

/**
 * Paging for GET /feedback (#378). Without `limit` the route keeps its old answer
 * (a bare array of every report with all comments), so older clients still work.
 */
class ListFeedbackQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @IsEnum(FeedbackStatus)
  status?: FeedbackStatus;

  @IsOptional()
  @IsIn(['ISSUE', 'IDEA'])
  type?: 'ISSUE' | 'IDEA';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  deleted?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  comments?: boolean;
}

class UpdateFeedbackStatusDto {
  @IsEnum(FeedbackStatus)
  status: FeedbackStatus;
}

class UpdateFeedbackDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;
}

class UpdateCommentDto {
  @IsString()
  @IsNotEmpty()
  comment: string;
}

class AddCommentDto {
  @IsString()
  @IsNotEmpty()
  comment: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => FeedbackAttachmentDto)
  attachments?: FeedbackAttachmentDto[];

  @IsOptional()
  @IsUUID()
  parentCommentId?: string;
}

/**
 * Most routes are for the signed-in dashboard user only. The five a triage
 * tool needs (list, read comments and history, comment, change status) also
 * accept a personal API token carrying feedback:read / feedback:write. Such a
 * token acts as its owner, so the service's own rules still decide what it
 * sees: a root administrator's token reaches every report, anyone else's only
 * their own.
 */
@Controller('feedback')
export class FeedbackController {
  constructor(private readonly feedbackService: FeedbackService) {}

  @UseGuards(JwtAuthGuard)
  @Post('attachments')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 21 * 1024 * 1024 } }),
  )
  async uploadAttachment(
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException(coded('FEEDBACK_FILE_REQUIRED', 'File is required'));
    }
    return this.feedbackService.uploadAttachment(
      user.sub,
      file.buffer,
      file.mimetype,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateFeedbackDto,
  ) {
    return this.feedbackService.create({
      userId: user.sub,
      email: user.email,
      url: dto.url,
      title: dto.title,
      description: dto.description,
      type: dto.type,
      attachments: dto.attachments,
      appVersion: dto.appVersion,
    });
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('feedback:read')
  @Get()
  async findAll(@CurrentUser() user: JwtPayload, @Query() query: ListFeedbackQueryDto = {}) {
    // Older clients (the feedback hook sent limit=500) keep the full list: only 1-100 pages.
    if (query.limit === undefined || query.limit > 100) {
      return this.feedbackService.findAllForUser(user.sub);
    }
    return this.feedbackService.findPageForUser(user.sub, {
      limit: query.limit,
      cursor: query.cursor,
      status: query.status,
      type: query.type,
      q: query.q,
      includeDeleted: query.deleted === true,
      withComments: query.comments !== false,
    });
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('feedback:write')
  @Patch(':id')
  async updateStatus(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateFeedbackStatusDto,
  ) {
    return this.feedbackService.updateStatus(user.sub, id, dto.status);
  }

  @UseGuards(JwtAuthGuard)
  @Put(':id')
  async updateFeedback(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateFeedbackDto,
  ) {
    return this.feedbackService.updateFeedback(user.sub, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async removeFeedback(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.feedbackService.removeFeedback(user.sub, id);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('feedback:read')
  @Get(':id/comments')
  async listComments(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.feedbackService.listComments(user.sub, id);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('feedback:write')
  @Post(':id/comments')
  async addComment(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: AddCommentDto,
  ) {
    return this.feedbackService.addComment(user.sub, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/comments/:commentId')
  async updateComment(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Body() dto: UpdateCommentDto,
  ) {
    return this.feedbackService.updateComment(user.sub, id, commentId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id/comments/:commentId')
  async removeComment(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
  ) {
    return this.feedbackService.removeComment(user.sub, id, commentId);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('feedback:read')
  @Get(':id/history')
  async listHistory(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.feedbackService.listHistory(user.sub, id);
  }
}
