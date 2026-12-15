import {
  BadRequestException,
  CallHandler,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  NestInterceptor,
  Param,
  PayloadTooLargeException,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Body,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { Observable, catchError, throwError } from 'rxjs';
import { CareersService, careersClosed } from './careers.service';
import { CV_MAX_BYTES } from './careers.constants';
import { FeatureFlagsService } from '../features/feature-flags.service';

/**
 * Refuses applications while the `careers` flag is off, before the upload is read (guards run
 * before the file interceptor). The service checks again, so the order holds either way.
 */
@Injectable()
export class CareersAcceptingGuard implements CanActivate {
  constructor(private readonly flags: FeatureFlagsService) {}

  async canActivate(): Promise<boolean> {
    if (!(await this.flags.isEnabled('careers'))) throw careersClosed();
    return true;
  }
}

/** Multer's own errors, said in the form's words: 413 `file_too_large`, 400 `invalid_upload`. */
@Injectable()
export class CvUploadErrorsInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((err) => {
        if (err instanceof PayloadTooLargeException) {
          return throwError(
            () =>
              new PayloadTooLargeException({
                message: 'The CV is larger than 10 MB.',
                code: 'file_too_large',
                details: { cv: 'Upload a file of at most 10 MB.' },
              }),
          );
        }
        if (err instanceof BadRequestException) {
          const res = err.getResponse();
          if (typeof res === 'object' && res && typeof (res as { code?: unknown }).code === 'string') return throwError(() => err);
          return throwError(
            () =>
              new BadRequestException({
                message: 'The upload could not be read. Attach one CV file in the "cv" field.',
                code: 'invalid_upload',
              }),
          );
        }
        return throwError(() => err);
      }),
    );
  }
}

/**
 * Public careers routes: no session, no token. Reading postings is open; applying is anonymous,
 * capped per address of origin and per e-mail, checked by Turnstile when its keys are set.
 */
@Controller('careers')
export class CareersPublicController {
  constructor(private readonly careers: CareersService) {}

  @Get('postings')
  list() {
    return this.careers.listPostings();
  }

  @Get('postings/:slug')
  get(@Param('slug') slug: string) {
    return this.careers.getPosting(slug);
  }

  /** multipart/form-data: the answers as text fields, the CV in `cv`, `turnstileToken`, honeypot `fax`. */
  @Post('postings/:slug/applications')
  @HttpCode(201)
  @UseGuards(CareersAcceptingGuard)
  @UseInterceptors(
    CvUploadErrorsInterceptor,
    FileInterceptor('cv', {
      limits: { fileSize: CV_MAX_BYTES, files: 1, fields: 40, fieldSize: 64 * 1024, fieldNameSize: 100, parts: 45 },
    }),
  )
  apply(
    @Param('slug') slug: string,
    // A plain object: the global ValidationPipe leaves it alone, so the service can keep the intake order.
    @Body() body: Record<string, unknown>,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    return this.careers.apply({
      slug,
      body: body ?? {},
      file: file ? { buffer: file.buffer, originalname: file.originalname, size: file.size } : null,
      ip: req.ip ?? null,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    });
  }
}
