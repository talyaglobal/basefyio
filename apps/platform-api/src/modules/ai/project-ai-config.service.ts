import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { roleAllows } from '../teams/role-permissions';
import { decryptField, encryptField } from '../../common/crypto/field-crypto';
import { AI_PROVIDERS, AiProviderError, AiProviderName, DEFAULT_MODELS, verifyKey } from './ai-provider';

export interface AiConfigView {
  configured: boolean;
  provider: AiProviderName | null;
  model: string | null;
  keyHint: string | null;
  defaultModels: Record<AiProviderName, string>;
}

export interface AiRuntimeConfig {
  provider: AiProviderName;
  apiKey: string;
  model: string | null;
}

/**
 * Bring-your-own key for the dashboard assistant. A project's key is used only for that project's
 * assistant chats, is stored encrypted, and is never returned: the API shows the provider, the model
 * and the last four characters.
 */
@Injectable()
export class ProjectAiConfigService {
  constructor(private readonly prisma: PrismaService) {}

  async get(projectId: string, userId: string): Promise<AiConfigView> {
    await this.access(projectId, userId, false);
    const row = await this.prisma.projectAiConfig.findUnique({ where: { projectId } });
    return this.view(row);
  }

  async set(projectId: string, userId: string, input: { provider?: unknown; apiKey?: unknown; model?: unknown }): Promise<AiConfigView> {
    await this.access(projectId, userId, true);
    const provider = input.provider as AiProviderName;
    if (!AI_PROVIDERS.includes(provider)) throw new BadRequestException(`provider must be one of: ${AI_PROVIDERS.join(', ')}`);
    const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : null;
    if (model && !/^[A-Za-z0-9._:/-]{1,80}$/.test(model)) throw new BadRequestException('model contains characters that are not allowed');

    let apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (!apiKey) {
      // Changing only the provider or model keeps the saved key, if it belongs to the same provider.
      const current = await this.prisma.projectAiConfig.findUnique({ where: { projectId } });
      if (!current || current.provider !== provider) throw new BadRequestException('apiKey is required');
      apiKey = decryptField(current.apiKeyEnc) ?? '';
    }
    if (apiKey.length < 8 || apiKey.length > 400 || /\s/.test(apiKey)) throw new BadRequestException('apiKey does not look like a valid key');

    try {
      await verifyKey(provider, apiKey, model);
    } catch (err) {
      const e = err as AiProviderError;
      throw new BadRequestException(`The ${provider} key was not accepted: ${e.message}`.slice(0, 300));
    }

    const row = await this.prisma.projectAiConfig.upsert({
      where: { projectId },
      create: { projectId, provider, apiKeyEnc: encryptField(apiKey) as string, keyLast4: apiKey.slice(-4), model, updatedBy: userId },
      update: { provider, apiKeyEnc: encryptField(apiKey) as string, keyLast4: apiKey.slice(-4), model, updatedBy: userId },
    });
    return this.view(row);
  }

  async remove(projectId: string, userId: string): Promise<AiConfigView> {
    await this.access(projectId, userId, true);
    await this.prisma.projectAiConfig.deleteMany({ where: { projectId } });
    return this.view(null);
  }

  /** The key the assistant uses for this project, when the caller belongs to the project's team. */
  async runtimeFor(projectId: string | undefined, userId: string): Promise<AiRuntimeConfig | null> {
    if (!projectId) return null;
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' }, team: { members: { some: { userId } } } },
      select: { aiConfig: true },
    });
    const row = project?.aiConfig;
    if (!row) return null;
    const apiKey = decryptField(row.apiKeyEnc);
    if (!apiKey || apiKey.startsWith('enc:')) return null;
    return { provider: row.provider as AiProviderName, apiKey, model: row.model };
  }

  private view(row: { provider: string; model: string | null; keyLast4: string } | null): AiConfigView {
    return {
      configured: !!row,
      provider: row ? (row.provider as AiProviderName) : null,
      model: row?.model ?? null,
      keyHint: row ? `…${row.keyLast4}` : null,
      defaultModels: DEFAULT_MODELS,
    };
  }

  private async access(projectId: string, userId: string, manage: boolean) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    const member = project.teamId
      ? await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } } })
      : null;
    if (!member) throw new ForbiddenException("Not a member of this project's team");
    if (manage && !(await roleAllows(this.prisma, project.teamId, member.role, 'canResetDbPassword'))) {
      throw new ForbiddenException("Your role cannot manage this project's AI key (it needs the credentials permission)");
    }
  }
}
