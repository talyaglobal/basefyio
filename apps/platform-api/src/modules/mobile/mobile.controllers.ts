import type { Type } from '@nestjs/common';
import { MobileAuthController } from './mobile-auth.controller';
import { MobileBootstrapController } from './mobile-bootstrap.controller';

/** Every controller of the mobile surface: what the module mounts and what the contract describes. */
export const MOBILE_CONTROLLERS: Type[] = [MobileAuthController, MobileBootstrapController];
