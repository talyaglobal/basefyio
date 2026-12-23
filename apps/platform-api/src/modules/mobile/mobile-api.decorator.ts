import { applyDecorators, Controller, UseFilters, UseGuards } from '@nestjs/common';
import { ApiDefaultResponse, ApiSecurity } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MobileErrorDto } from './dto/error.dto';
import { MobileExceptionFilter } from './mobile-exception.filter';
import { MobileApiEnabledGuard, MobileClientGuard } from './mobile.guards';

/** The path prefix of the versioned mobile surface, without the global `/api`. */
export const MOBILE_API_PREFIX = 'mobile/v1';

/**
 * A controller of `/api/mobile/v1`. The order of the guards matters: the switch first (404), then the
 * client header (400, 426: an old app must learn that it is old even when it is signed out), then the
 * dashboard session (401; personal API tokens are refused with 403).
 */
export const MobileApiController = (path = '') =>
  applyDecorators(
    Controller(path ? `${MOBILE_API_PREFIX}/${path}` : MOBILE_API_PREFIX),
    UseFilters(MobileExceptionFilter),
    UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard),
    // One requirement with both, not two: two would mean "either".
    ApiSecurity({ session: [], client: [] }),
    ApiDefaultResponse({ type: MobileErrorDto, description: 'Any failure. `code` is stable; `message` is English.' }),
  );
