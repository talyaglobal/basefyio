import { ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AiProviderName } from './ai-provider';
import { AI_PRICE_VERSION, billedMicros, costMicros, embeddingPriceFor, ModelPrice, priceFor } from './ai-pricing';
import type { EmbeddingProviderId } from '../embedding/providers/embedding-provider';

/** A provider and model that may serve a platform-key embedding call (the primary, and a fallback if any). */
export interface EmbeddingCandidate {
  provider: EmbeddingProviderId;
  model: string;
}

/**
 * Embedding providers whose platform-key calls are always metered, whatever AI_PLATFORM_METERING_ENABLED
 * says: we pay for them per token and they exist on the platform only to be resold (owner, 2026-12-14).
 */
export const ALWAYS_METERED_EMBEDDING_PROVIDERS: ReadonlySet<EmbeddingProviderId> = new Set(['openrouter']);

/** Billing floor on the provider's cost (owner, 2026-12-14: platform AI is billed at 2x cost, never less). */
export const MIN_MARKUP = 2;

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
 * Embeddings on a platform key are metered the same way (assertEmbeddingAllowed / recordEmbedding) only when
 * AI_EMBEDDING_METERING_ENABLED=true as well (default off), and always when the provider is OpenRouter.
 *
 * This service only measures and limits. AiUsageInvoicingService puts the billed amount on a Stripe invoice
 * once a month; a team whose AI invoice failed to pay is refused here until it is paid.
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

  /** Billing multiplier on the provider's price (default 2, clamped to 2..10: never below twice the cost). */
  markup(): number {
    const raw = Number(this.config.get('AI_PLATFORM_MARKUP') ?? MIN_MARKUP);
    if (!Number.isFinite(raw)) return MIN_MARKUP;
    return Math.min(10, Math.max(MIN_MARKUP, raw));
  }

  /** Embedding metering has its own switch (default off), so turning on chat metering never changes embeddings. */
  embeddingMeteringEnabled(): boolean {
    return this.enabled() && String(this.config.get('AI_EMBEDDING_METERING_ENABLED') ?? '').toLowerCase() === 'true';
  }

  /** Whether platform-key embedding calls served by these providers must be metered. */
  embeddingMetered(providers: Array<{ provider: EmbeddingProviderId }>): boolean {
    return this.embeddingMeteringEnabled() || providers.some((p) => ALWAYS_METERED_EMBEDDING_PROVIDERS.has(p.provider));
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
    await this.assertWithinCap(teamId);
  }

  /**
   * Throws 402 when a platform-key embedding call may not run: no team to bill, a candidate model without a
   * price (fail closed), an unpaid AI invoice, or the monthly cap reached. A no-op while metering is off,
   * unless a candidate is always metered (OpenRouter).
   */
  async assertEmbeddingAllowed(teamId: string | null, candidates: EmbeddingCandidate[]): Promise<void> {
    if (candidates.length === 0 || !this.embeddingMetered(candidates)) return;
    if (!teamId) throw this.refuse('ai_team_required', 'Platform embeddings need a team to bill.');
    for (const c of candidates) {
      if (!embeddingPriceFor(c.provider, c.model)) {
        throw this.refuse(
          'ai_model_not_priced',
          `The ${c.provider} embedding model "${c.model}" is not available on the platform key. Add your own provider key in the project's AI settings.`,
        );
      }
    }
    await this.assertWithinCap(teamId);
  }

  private async assertWithinCap(teamId: string): Promise<void> {
    if (await this.hasUnpaidInvoice(teamId)) {
      throw this.refuse(
        'ai_invoice_unpaid',
        'The last invoice for platform AI could not be charged. Update the card in Billing, or add your own provider key in the project\'s AI settings.',
      );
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
    await this.write({ ...input, teamId: input.teamId }, priceFor(input.provider, input.model));
  }

  /**
   * Records one finished platform-key embedding call: input tokens as the provider reported them (the caller
   * falls back to an estimate), no output tokens. Never throws.
   */
  async recordEmbedding(input: {
    teamId: string | null;
    projectId?: string | null;
    userId?: string | null;
    provider: EmbeddingProviderId;
    model: string;
    inputTokens: number;
  }): Promise<void> {
    if (!input.teamId || !this.embeddingMetered([input])) return;
    const price = embeddingPriceFor(input.provider, input.model);
    if (!price) {
      // assertEmbeddingAllowed refuses unpriced candidates, so this means a caller skipped it.
      this.logger.error(`Unpriced platform embedding ${input.provider}/${input.model} for team ${input.teamId} was not billed`);
      return;
    }
    await this.write({ ...input, teamId: input.teamId, outputTokens: 0 }, price);
  }

  private async write(
    input: {
      teamId: string;
      projectId?: string | null;
      userId?: string | null;
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
    },
    price: ModelPrice | null,
  ): Promise<void> {
    if (!price) return;
    try {
      const inputTokens = Math.max(0, Math.round(input.inputTokens));
      const outputTokens = Math.max(0, Math.round(input.outputTokens));
      const cost = costMicros(price, inputTokens, outputTokens);
      const markup = this.markup();
      await this.prisma.aiUsageEvent.create({
        data: {
          teamId: input.teamId,
          projectId: input.projectId ?? null,
          userId: input.userId ?? null,
          provider: input.provider.slice(0, 16),
          model: input.model.slice(0, 80),
          inputTokens,
          outputTokens,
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

  private async hasUnpaidInvoice(teamId: string): Promise<boolean> {
    const n = await this.prisma.aiUsageInvoice.count({ where: { teamId, status: 'payment_failed' } });
    return n > 0;
  }

  private refuse(code: string, message: string): HttpException {
    return new HttpException({ statusCode: HttpStatus.PAYMENT_REQUIRED, error: code, message }, HttpStatus.PAYMENT_REQUIRED);
  }
}
