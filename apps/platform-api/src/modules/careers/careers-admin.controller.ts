import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { JobApplicationStatus, JobEmploymentType, JobWorkMode } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { CareersAdminService } from './careers-admin.service';
import { cvContentDisposition } from './careers-cv';
import { sendStream } from '../../common/utils/send-stream';

const MD_MAX = 20_000;

class PostingDto {
  @IsOptional() @IsString() @MaxLength(120) slug?: string;
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @IsOptional() @IsString() @MaxLength(80) team?: string;
  @IsOptional() @IsString() @MaxLength(160) location?: string | null;
  @IsOptional() @IsEnum(JobWorkMode) workMode?: JobWorkMode | null;
  @IsOptional() @IsEnum(JobEmploymentType) employmentType?: JobEmploymentType;
  @IsOptional() @IsString() @MaxLength(200) compensation?: string | null;
  @IsOptional() @IsString() @MaxLength(300) summary?: string;
  @IsOptional() @IsString() @MaxLength(MD_MAX) about?: string;
  @IsOptional() @IsString() @MaxLength(MD_MAX) responsibilities?: string;
  @IsOptional() @IsString() @MaxLength(MD_MAX) requirements?: string;
  @IsOptional() @IsString() @MaxLength(MD_MAX) niceToHave?: string | null;
  @IsOptional() @IsString() @MaxLength(MD_MAX) offer?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(-100000) @Max(100000) sortOrder?: number;
  @IsOptional() @IsDateString() closesAt?: string | null;
}

class CreatePostingDto extends PostingDto {
  @IsString() @IsNotEmpty() @MaxLength(160) declare title: string;
}

class ApplicationsQueryDto {
  @IsOptional() @IsEnum(JobApplicationStatus) status?: JobApplicationStatus;
  @IsOptional() @ValidateIf((o) => o.postingId !== 'open') @IsUUID() postingId?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @IsUUID() cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

class UpdateApplicationDto {
  @IsOptional() @IsEnum(JobApplicationStatus) status?: JobApplicationStatus;
  /** 1–5, or null to clear. */
  @IsOptional() @ValidateIf((o) => o.rating !== null) @IsInt() @Min(1) @Max(5) rating?: number | null;
}

class AddNoteDto {
  @IsString() @IsNotEmpty() @MaxLength(5000) body: string;
}

class AcceptingDto {
  @IsBoolean() enabled: boolean;
}

/** Careers in the root console: postings, applications, the CV download, erasure and the switch. */
@Controller('admin/careers')
@UseGuards(JwtAuthGuard, RootRoleGuard)
export class CareersAdminController {
  constructor(private readonly careers: CareersAdminService) {}

  @Get('summary')
  summary() {
    return this.careers.summary();
  }

  @Put('accepting')
  setAccepting(@Body() dto: AcceptingDto) {
    return this.careers.setAccepting(dto.enabled);
  }

  // ── Postings ──

  @Get('postings')
  listPostings() {
    return this.careers.listPostings();
  }

  @Post('postings')
  createPosting(@Body() dto: CreatePostingDto) {
    return this.careers.createPosting(dto);
  }

  @Get('postings/:id')
  getPosting(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.getPosting(id);
  }

  @Patch('postings/:id')
  updatePosting(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PostingDto) {
    return this.careers.updatePosting(id, dto);
  }

  @Delete('postings/:id')
  deletePosting(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.deletePosting(id);
  }

  @Post('postings/:id/publish')
  publish(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.publishPosting(id);
  }

  @Post('postings/:id/close')
  close(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.closePosting(id);
  }

  @Post('postings/:id/reopen')
  reopen(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.reopenPosting(id);
  }

  // ── Applications ──

  @Get('applications')
  listApplications(@Query() query: ApplicationsQueryDto) {
    return this.careers.listApplications(query);
  }

  @Post('applications/purge-expired')
  purgeExpired() {
    return this.careers.purgeExpired();
  }

  @Get('applications/:id')
  getApplication(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.getApplication(id);
  }

  @Patch('applications/:id')
  updateApplication(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateApplicationDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.careers.updateApplication(id, user.sub, dto);
  }

  @Post('applications/:id/notes')
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddNoteDto, @CurrentUser() user: JwtPayload) {
    return this.careers.addNote(id, user.sub, dto.body);
  }

  /** Always a download, never rendered: attachment, nosniff, the type decided from the bytes at intake. */
  @Get('applications/:id/cv')
  async downloadCv(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const cv = await this.careers.openCv(id);
    res.setHeader('Content-Type', cv.mime);
    res.setHeader('Content-Disposition', cvContentDisposition(cv.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    if (cv.size != null) res.setHeader('Content-Length', String(cv.size));
    sendStream(res, cv.stream);
  }

  @Delete('applications/:id')
  deleteApplication(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.deleteApplication(id);
  }
}
