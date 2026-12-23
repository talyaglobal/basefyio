import type { Type } from '@nestjs/common';
import { MobileAuthController } from './mobile-auth.controller';
import { MobileBootstrapController } from './mobile-bootstrap.controller';
import { MobileDevicesController } from './mobile-devices.controller';

/** Every controller of the mobile surface: what the module mounts and what the contract describes. */
export const MOBILE_CONTROLLERS: Type[] = [MobileAuthController, MobileBootstrapController, MobileDevicesController];
