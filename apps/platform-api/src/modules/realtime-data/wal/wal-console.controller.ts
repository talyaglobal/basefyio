import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../../common/guards/root-role.guard';
import { WalDecoderService } from './wal-decoder.service';
import { WalGatesService } from './wal-gates.service';
import { WalSlotGuardService } from './wal-slot-guard.service';

/**
 * ROOT console for realtime from the database log (plan Stage 3): the slots Postgres holds, the guard's
 * last run, the breaker, and the streams this process runs. Reopening the breaker is the only write.
 */
@Controller('root/realtime-wal')
@UseGuards(JwtAuthGuard, RootRoleGuard)
export class WalConsoleController {
  constructor(
    private readonly guard: WalSlotGuardService,
    private readonly gates: WalGatesService,
    private readonly decoder: WalDecoderService,
  ) {}

  @Get()
  async status() {
    const [slots, breaker, blockedBy] = await Promise.all([
      this.guard.readSlots(),
      this.guard.breakerState(),
      this.gates.platformBlockedBy(),
    ]);
    return {
      mode: this.gates.mode,
      blockedBy,
      breaker,
      guard: this.guard.lastRun,
      limits: this.guard.limits(),
      slots,
      // Streams of this process only; the lease holder is the one that runs them.
      streams: this.decoder.status(),
      leader: this.decoder.isLeader(),
    };
  }

  @Post('breaker/reopen')
  @HttpCode(200)
  reopen() {
    return this.guard.reopenBreaker();
  }
}
