import { applyDecorators, UseFilters } from '@nestjs/common';
import { ApiDefaultResponse, ApiSecurity } from '@nestjs/swagger';
import { MobileErrorDto } from './dto/error.dto';
import { MobileExceptionFilter } from './mobile-exception.filter';

/**
 * Errors and contract of a controller under `/api/mobile/v1`. Its path and guards are written out on each
 * controller, where a reader and the route inventories (docs/route-inventory.ts, api-tokens/token-route-policy.spec.ts)
 * see them:
 *
 *   @Controller('mobile/v1/…')
 *   @UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard)
 *   @MobileApi()
 *
 * The order of the guards matters: the switch first (404), then the client header (400, 426: an old app must learn
 * that it is old even when it is signed out), then the dashboard session (401; personal API tokens get 403).
 * openapi.spec.ts checks it.
 */
export const MobileApi = () =>
  applyDecorators(
    UseFilters(MobileExceptionFilter),
    // One requirement with both, not two: two would mean "either".
    ApiSecurity({ session: [], client: [] }),
    ApiDefaultResponse({ type: MobileErrorDto, description: 'Any failure. `code` is stable; `message` is English.' }),
  );
