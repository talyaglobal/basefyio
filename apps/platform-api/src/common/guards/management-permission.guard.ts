import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  MANAGEMENT_PERMISSION_KEY,
  ManagementPermission,
} from '../decorators/management-permission.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../errors/coded';

@Injectable()
export class ManagementPermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermission = this.reflector.getAllAndOverride<ManagementPermission>(
      MANAGEMENT_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    // A route that uses this guard without naming a permission is a mistake: refuse it, never let it through.
    if (!requiredPermission) throw new ForbiddenException(coded('FORBIDDEN', 'Forbidden'));

    const req = context.switchToHttp().getRequest();
    const sub: string | undefined = req.user?.sub;
    if (!sub) throw new ForbiddenException(coded('FORBIDDEN', 'Forbidden'));

    const user = await this.prisma.user.findUnique({
      where: { id: sub },
      select: { role: true },
    });
    if (!user) throw new ForbiddenException(coded('FORBIDDEN', 'Forbidden'));
    if (user.role === 'ROOT') return true;

    const rolePermission = await this.prisma.rolePermission.findUnique({
      where: { role: user.role },
      select: {
        canAccessManagement: true,
        canManageUsers: true,
        canManageTeams: true,
        canManagePlans: true,
        canManageUserPackages: true,
        canModerateFeedback: true,
        canViewAuditLogs: true,
        canViewRootAlerts: true,
      },
    });

    if (!rolePermission || rolePermission[requiredPermission] !== true) {
      throw new ForbiddenException(
        coded('PERMISSION_REQUIRED', `You do not have permission: ${requiredPermission}`, { permission: requiredPermission }),
      );
    }

    return true;
  }
}
