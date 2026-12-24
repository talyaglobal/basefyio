import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Req, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MobileDeviceListDto, MobileDeviceRevokedDto, RegisterPushTokenDto } from './dto/device.dto';
import { MobileApi } from './mobile-api.decorator';
import type { MobileClient } from './mobile-client';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileApiEnabledGuard, MobileClientGuard } from './mobile.guards';

@ApiTags('Devices')
@Controller('mobile/v1/devices')
@UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard)
@MobileApi()
export class MobileDevicesController {
  constructor(private readonly devices: MobileDevicesService) {}

  @Get()
  @ApiOperation({ summary: 'The devices signed in to the app, most recently used first' })
  @ApiOkResponse({ type: MobileDeviceListDto })
  async listDevices(@CurrentUser() user: JwtPayload): Promise<MobileDeviceListDto> {
    return { devices: await this.devices.list(user.sub) };
  }

  @Put(':id/push-token')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Set or remove the push token of this device',
    description: 'Call it at every start of the app and whenever the system hands out a new token. 404 `device_not_found`: this device was signed out.',
  })
  @ApiNoContentResponse()
  registerPushToken(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: RegisterPushTokenDto,
    @Req() req: { mobileClient?: MobileClient },
  ): Promise<void> {
    return this.devices.setPushToken(user.sub, id, dto, req.mobileClient?.version);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Sign a device out',
    description: 'Also how the app signs itself out. 503: it may still be signed in and stays listed, try again.',
  })
  @ApiOkResponse({ type: MobileDeviceRevokedDto })
  revokeDevice(@CurrentUser() user: JwtPayload, @Param('id') id: string): Promise<MobileDeviceRevokedDto> {
    return this.devices.revoke(user, id);
  }
}
