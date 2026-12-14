import { ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AiProviderName } from './ai-provider';
import { AI_PRICE_VERSION, billedMicros, costMicros, priceFor } from './ai-pricing';

export interface AiUsageSummary {
  enabled: boolean;
  month: string;
  markup: number;
  /** What the team has been billed for platform-key AI this calendar month (UTC), in USD. */
  billedUsd: number;
  /** What the providers charged us for the same calls, in USD. */
  costUsd: number;
  capUsd: number;
  calls: number;
}

const MICROS_PER_USD = 1_000_000;

/**
 * Metering and spend caps for AI that runs on a platform provider key.
 *
 * Off unless AI_PLATFORM_METERING_ENABLED=true: with it off the assistant behaves exactly as before and
 * nothing here runs. With it on, a call is refused (HTTP 402) before it is made when the team has
 * reached its monthly cap or the model has no known price, and every platform-key call is recorded
 * with the provider's own token counts. A project that brings its own key is never metered or capped.
 *
 * This service only measures and limits. Putting the amount on an invoice is a separate, owner-approved
 * step: nothing here touches payments.
 */
@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  enabled(): boolean {
    return String(this.config.get('AI_PLATFORM_METERING_ENABLED') ?? '').toLowerCase() === 'true';
  }

  /** Billing multiplier on the provider's price (default 2, clamped to 1..10). */
  markup(): number {
    const raw = Number(this.config.get('AI_PLATFORM_MARKUP') ?? 2);
    if (!Number.isFinite(raw)) return 2;
    return Math.min(10, Math.max(1, raw));
  }

  /** Monthly cap per team on platform-key AI, in USD billed (default 20; 0 refuses every platform call). */
  capUsd(): number {
    const raw = Number(this.config.get('AI_PLATFORM_TEAM_MONTHLY_CAP_USD') ?? 20);
    return Number.isFinite(raw) && raw >= 0 ? raw : 20;
  }

  private monthStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  }

  /** Throws 402 when this platform-key call may not run. A no-op while metering is off. */
  async assertAllowed(teamId: string | null, provider: AiProviderName, model: string): Promise<void> {
    if (!this.enabled()) return;
    if (!teamId) throw this.refuse('ai_team_required', 'Platform AI needs a team to bill.');
    if (!priceFor(provider, model)) {
      throw this.refuse('ai_model_not_priced', `The ${provider} model "${model}" is not available on the platform key.`);
    }
    const capMicros = BigInt(Math.round(this.capUsd() * MICROS_PER_USD));
    const used = await this.billedThisMonth(teamId);
    if (used >= capMicros) {
      throw this.refuse(
        'ai_monthly_cap_reached',
        `The monthly limit for platform AI (USD ${this.capUsd().toFixed(2)}) is reached. Add your own provider key in the project's AI settings, or try again next month.`,
      );
    }
  }

  /** Records one finished platform-key call. Never throws: a failed write must not break the answer. */
  async record(input: {
    teamId: string | null;
    projectId?: string | null;
    userId?: string | null;
    provider: AiProviderName;
    model: string;
    inputTokens: number;
    outputTokens: number;
  }): Promise<void> {
    if (!this.enabled() || !input.teamId) return;
    const price = priceFor(input.provider, input.model);
    if (!price) return;
    try {
      const cost = costMicros(price, input.inputTokens, input.outputTokens);
      const markup = this.markup();
      await this.prisma.aiUsageEvent.create({
        data: {
          teamId: input.teamId,
          projectId: input.projectId ?? null,
          userId: input.userId ?? null,
          provider: input.provider,
          model: input.model,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          costMicros: cost,
          billedMicros: billedMicros(cost, markup),
          markup,
          priceVersion: AI_PRICE_VERSION,
        },
      });
    } catch (err: any) {
      this.logger.error(`Could not record AI usage for team ${input.teamId}: ${err?.message}`);
    }
  }

  /** The usage of the team that owns the project, for a member of that team. */
  async summaryForProject(projectId: string, userId: string): Promise<AiUsageSummary> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true },
    });
    if (!project?.teamId) throw new NotFoundException('Project not found');
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException("Not a member of this project's team");
    return this.summary(project.teamId);
  }

  async summary(teamId: string): Promise<AiUsageSummary> {
    const since = this.monthStart();
    const agg = await this.prisma.aiUsageEvent.aggregate({
      where: { teamId, createdAt: { gte: since } },
      _sum: { billedMicros: true, costMicros: true },
      _count: { _all: true },
    });
    return {
      enabled: this.enabled(),
      month: since.toISOString().slice(0, 7),
      markup: this.markup(),
      billedUsd: Number(agg._sum.billedMicros ?? 0n) / MICROS_PER_USD,
      costUsd: Number(agg._sum.costMicros ?? 0n) / MICROS_PER_USD,
      capUsd: this.capUsd(),
      calls: agg._count._all,
    };
  }

  private async billedThisMonth(teamId: string): Promise<bigint> {
    const agg = await this.prisma.aiUsageEvent.aggregate({
      where: { teamId, createdAt: { gte: this.monthStart() } },
      _sum: { billedMicros: true },
    });
    return agg._sum.billedMicros ?? 0n;
  }

  private refuse(code: string, message: string): HttpException {
    return new HttpException({ statusCode: HttpStatus.PAYMENT_REQUIRED, error: code, message }, HttpStatus.PAYMENT_REQUIRED);
  }
}
