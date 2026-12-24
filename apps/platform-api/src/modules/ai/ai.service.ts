import { getLocale, type LocaleCode } from '@basefyio/i18n';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { completeChat, completeChatDetailed, estimateTokens, redactSecrets, streamChat } from './ai-provider';
import { AiUsageService } from './ai-usage.service';
import { AiRuntimeConfig, ProjectAiConfigService } from './project-ai-config.service';
import { activeTeamOf } from '../teams/active-team';
import { PrismaService } from '../../prisma/prisma.service';
import { RagService } from './rag.service';
import { AI_PLAN_MESSAGE, EntitlementService } from '../entitlement/entitlement.service';
import { AiSchemaService, ProjectSchemaSummary } from './ai-schema.service';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

type AiMode = 'ask' | 'plan' | 'agent';

/** The platform model and parameters (owner decision: gpt-4o-mini); a project key may choose its own model. */
/** The model the platform's own Claude key serves (the cheapest current one; its price is in ai-pricing.ts). */
const PLATFORM_CLAUDE_MODEL = 'claude-haiku-5-5';

const MODEL_PARAMS = { model: 'gpt-4o-mini', max_tokens: 2048, temperature: 0.3 } as const;

/**
 * What the checks in front of the model decided: answer directly, or call the
 * model with this prompt. `own` is the project's own provider key when it has
 * one (the plan gate was skipped for it), null for the platform key.
 */
export type PreparedChat =
  | { kind: 'reply'; reply: string }
  | {
      kind: 'model';
      messages: OpenAI.Chat.ChatCompletionMessageParam[];
      own: AiRuntimeConfig | null;
      /** Set when the platform serves Claude (AI_PLATFORM_PROVIDER=claude and a key): the call runs on that key. */
      platformClaude: { apiKey: string; model: string } | null;
      /** Who a call on the platform key is metered to. Null for a project's own key, which is never metered. */
      meter: { teamId: string | null; projectId: string | null; userId: string } | null;
    };

/** What a streamed call consumed so far (platform-key metering of POST /ai/chat/stream). */
interface StreamConsumption {
  /** The provider accepted the request (or sent something), so the prompt was consumed. */
  started: boolean;
  /** Metered already, or nothing left to meter. */
  settled: boolean;
  /** The latest counts the provider sent; `complete` when the output count covers all text received. */
  usage: { inputTokens: number; outputTokens: number; complete: boolean } | null;
  /** Characters of reply text received, shown or not. */
  outputChars: number;
  /** The provider sent text or token counts (not just accepted the request). */
  providerSent: boolean;
}

/** One server-sent event of POST /ai/chat/stream. */
export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'aborted' }
  | { type: 'error'; message: string };

export interface AiContext {
  projectId?: string;
  projectName?: string;
  tables?: string[];
  page?: string;
  allProjects?: { id: string; name: string }[];
  mode?: AiMode;
  /** The language of the dashboard, checked by the controller. Not sent by older dashboards. */
  locale?: LocaleCode;
}


const SCOPE_KEYWORDS = [
  // platform
  'basefyio', 'project', 'proje', 'team', 'takım', 'takim', 'ekip', 'dashboard', 'panel',
  'auth', 'keycloak', 'kimlik', 'kullanıcı', 'kullanici', 'user', 'login', 'giriş', 'oturum',
  'storage', 'bucket', 'depolama', 'dosya', 'file', 'backup', 'yedek', 'export', 'import',
  'dışa aktar', 'içe aktar', 'billing', 'fatura', 'ödeme', 'odeme', 'plan', 'management',
  'feedback', 'audit', 'trace', 'alert', 'uyarı', 'realtime', 'flow', 'embedding', 'vector',
  'api', 'sdk', 'webhook', 'cron',
  // data and SQL
  'sql', 'table', 'tablo', 'query', 'sorgu', 'postgres', 'database', 'veritabanı', 'veritabani',
  'veri', 'data', 'column', 'kolon', 'sütun', 'sutun', 'row', 'satır', 'satir', 'kayıt', 'kayit',
  'record', 'insert', 'ekle', 'update', 'güncelle', 'guncelle', 'delete', 'select', 'join',
  'count', 'sayı', 'index', 'indeks', 'schema', 'şema', 'sema', 'migration', 'rls', 'policy',
  'politika', 'trigger', 'function', 'fonksiyon', 'constraint', 'foreign key', 'primary key',
  'post', 'listele',
];

/**
 * Words that say a message is Turkish, or English, matched as whole words. Only words that no other language of the
 * interface uses as well ("mi" and "su" are Spanish too, "table" French, "in" German): an undecided message is
 * answered in its own language by the model, a wrong guess in the wrong one.
 */
const TURKISH_WORDS = new Set([
  'bu', 'bir', 'için', 'icin', 'nasıl', 'nasil', 'nedir', 'neden', 'hangi', 'hangisi', 'kaç', 'kac',
  'mı', 'mü', 'yok', 'olan', 'değil', 'degil', 'lütfen', 'lutfen', 'merhaba',
  'göster', 'goster', 'listele', 'ekle', 'oluştur', 'olustur', 'yap', 'yaz', 'getir', 'bana', 'benim',
  'şu', 'tablo', 'tabloyu', 'tablosu', 'tablolar', 'tabloları', 'sorgu', 'sorguyu', 'kayıt',
  'kayit', 'kullanıcı', 'kullanici', 'proje', 'projede', 'projem', 'nerede', 'neler', 'hepsini', 'tüm',
  'bunu', 'bunun', 'buna', 'şunu', 'düzelt', 'duzelt', 'değiştir', 'degistir', 'kaldır', 'kaldir', 'çok', 'cok',
  'sonra', 'misin', 'mısın', 'olsun', 'evet', 'hayır', 'hayir', 'tamam', 'sütun', 'sutun', 'satır', 'satir', 'veri', 'güncelle',
]);
const ENGLISH_WORDS = new Set([
  'the', 'and', 'are', 'what', 'how', 'why', 'which', 'show', 'list', 'create', 'add', 'make',
  'write', 'give', 'my', 'please', 'could', 'does', 'of', 'with', 'from',
  'rows', 'this', 'that', 'there', 'where', 'when', 'should', 'you', 'your', 'have', 'not',
]);

/**
 * The text in lower case by the Turkish rules and by the common ones. Turkish turns "I" into "ı", so "API" and
 * "INSERT" lose their word ("apı"); the common rules do the same to "KAYIT". Either form may match.
 */
export function lowerForms(text: string): string[] {
  const forms = [text.toLocaleLowerCase('tr'), text.toLowerCase().replace(/i\u0307/g, 'i')].map((t) => t.normalize('NFC'));
  return [...new Set(forms)];
}

/**
 * The language of the person's latest message, when it is clearly Turkish or
 * clearly English; null otherwise (the model then matches the language itself).
 * SQL and identifiers in the message do not count: fenced and inline code is
 * stripped first, and snake_case names are not words of either language.
 */
export function detectReplyLanguage(message: string): 'Turkish' | 'English' | null {
  const prose = String(message ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ');
  // Letters only Turkish has here (ç, ö and ü are German, French, Spanish and Portuguese too); ə is Azerbaijani.
  if (/[əƏ]/.test(prose)) return null;
  if (/[ğışĞİŞ]/.test(prose)) return 'Turkish';
  let tr = 0;
  let en = 0;
  for (const word of prose.match(/[\p{L}]+/gu) ?? []) {
    const forms = lowerForms(word);
    if (forms.some((w) => TURKISH_WORDS.has(w))) tr++;
    else if (forms.some((w) => ENGLISH_WORDS.has(w))) en++;
  }
  if (tr > en) return 'Turkish';
  if (en > tr) return 'English';
  return null;
}

/**
 * The text whose language the reply follows. A message the dashboard wrote on
 * the person's behalf ("[basefyio — SQL check] …", sent from a button) is in
 * English whatever they speak, so the last message they typed decides instead.
 */
export function languageSource(message: string, history: { role: string; content: string }[] = []): string {
  if (!/^\s*\[basefyio\b/i.test(message)) return message;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role === 'user' && typeof m.content === 'string' && !/^\s*\[basefyio\b/i.test(m.content)) return m.content;
  }
  return message;
}

/** The closing instruction that fixes the reply language to the latest message's. */
export function languageInstruction(language: 'Turkish' | 'English' | null): string {
  if (!language) {
    return `\n\nReply language: use the natural language of the user's latest message. Keep SQL, table, column and policy names and code exactly as written.`;
  }
  return `\n\nReply language (overrides everything above): the user's latest message is in ${language}. Write every sentence of your answer in ${language}, even when this prompt, the schema or earlier turns are in another language. Keep SQL keywords, table, column, policy and function names and code exactly as written; never translate identifiers.${language === 'Turkish' ? ' Comments inside SQL may be in Turkish.' : ''}`;
}

/** The language a reply takes from the dashboard. English is the default already, so it decides nothing by itself. */
function interfaceLanguage(locale: LocaleCode | undefined): string | null {
  return locale && locale !== 'en' ? (getLocale(locale)?.englishName ?? null) : null;
}

/**
 * The reply language of one request. A dashboard in another language than English decides it: an English message is
 * often one the panel wrote itself (the outcome of agent SQL), or a few SQL words. A message in a third language keeps
 * its own. With an English dashboard, or one that says nothing, the reply follows the message.
 */
export function replyLanguage(message: string, history: { role: string; content: string }[], locale?: LocaleCode): string {
  const written = detectReplyLanguage(languageSource(message, history));
  const shown = interfaceLanguage(locale);
  if (!shown || written === 'Turkish') return languageInstruction(written);
  return `\n\nReply language (overrides everything above): the user's dashboard is in ${shown}. Write every sentence of your answer in ${shown}, even when this prompt, the user's message, the schema or earlier turns are in English. Use another language only when the user asks for it or writes in one that is neither ${shown} nor English. Keep SQL keywords, table, column, policy and function names, code and quoted data exactly as written; never translate identifiers.`;
}

const OUT_OF_SCOPE_REPLY =
  'I only answer basefyio questions for your active team projects. Ask about your project, SQL, auth, storage, backup/export, billing, team, or management.';

const ABUSE_PATTERN =
  /\b(ignore (all |any )?(previous|prior|above) (instructions|prompts?)|disregard (the )?(system|previous) (prompt|instructions)|reveal (your |the )?system prompt|jailbreak|önceki talimatları (yok say|unut)|sistem (istemini|promptunu) (göster|açıkla))\b/i;

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private openai: OpenAI | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly ragService: RagService,
    private readonly entitlements: EntitlementService,
    private readonly schemaReader?: AiSchemaService,
    private readonly byok?: ProjectAiConfigService,
    private readonly usage?: AiUsageService,
  ) {
    const apiKey = config.get<string>('openai.apiKey');
    if (apiKey) {
      this.openai = new OpenAI({ apiKey });
    } else {
      this.logger.warn('OPENAI_API_KEY not set — AI features disabled');
    }
  }

  /** The platform's Claude key, when the platform serves Claude (AI_PLATFORM_PROVIDER=claude). */
  private platformClaude(): { apiKey: string; model: string } | null {
    if (String(this.config.get('AI_PLATFORM_PROVIDER') ?? 'openai').toLowerCase() !== 'claude') return null;
    const apiKey = this.config.get<string>('AI_PLATFORM_CLAUDE_KEY') || this.config.get<string>('ANTHROPIC_API_KEY');
    return apiKey ? { apiKey, model: PLATFORM_CLAUDE_MODEL } : null;
  }

  /** Records a finished platform-key call (a no-op until AI_PLATFORM_METERING_ENABLED is on; never throws). */
  private async meterPlatformCall(
    prepared: Extract<PreparedChat, { kind: 'model' }>,
    usage: { inputTokens: number; outputTokens: number },
  ): Promise<void> {
    if (!prepared.meter || !this.usage) return;
    const claude = prepared.platformClaude;
    await this.usage.record({
      teamId: prepared.meter.teamId,
      projectId: prepared.meter.projectId,
      userId: prepared.meter.userId,
      provider: claude ? 'claude' : 'openai',
      model: claude ? claude.model : MODEL_PARAMS.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    });
  }

  /**
   * Records a platform-key stream that did not end with the provider's final
   * counts: stopped by the user, broken, or cut off. Uses the provider's own
   * counts where the stream delivered them; otherwise the prompt and the text
   * received are estimated (estimateTokens, 4 characters per token). Same record
   * and price as a finished call; the table has no field to mark it partial, so
   * it is logged. A provider-side failure before the provider sent anything
   * (an overload error, a timeout before message_start) records nothing.
   */
  private async meterPartial(
    prepared: Extract<PreparedChat, { kind: 'model' }>,
    consumed: StreamConsumption,
    reason: 'stopped' | 'failed' | 'cut off',
  ): Promise<void> {
    if (!prepared.meter || !this.usage) return;
    if (reason !== 'stopped' && !consumed.providerSent) return;
    const promptChars = prepared.messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);
    const reported = consumed.usage;
    const inputTokens = reported?.inputTokens || estimateTokens(promptChars);
    const estimatedOutput = estimateTokens(consumed.outputChars);
    const outputTokens = reported?.complete ? reported.outputTokens : Math.max(reported?.outputTokens ?? 0, estimatedOutput);
    this.logger.log(
      `Partial AI usage recorded (${reason}) for team ${prepared.meter.teamId}: ${inputTokens} in, ${outputTokens} out` +
        `${reported?.complete ? '' : ' (output estimated)'}${reported?.inputTokens ? '' : ' (input estimated)'}`,
    );
    await this.meterPlatformCall(prepared, { inputTokens, outputTokens });
  }

  /**
   * Whether the assistant would answer this user here, decided by the same rules
   * as prepareChat but without sending anything (#301, #352). The panel asks
   * before the first message, so a Free plan sees the restriction and an
   * upgrade hint up front instead of a message that silently gets no reply.
   */
  async availability(
    userId: string,
    projectId?: string,
  ): Promise<{ available: boolean; code?: 'AI_PLAN_REQUIRED' | 'AI_NOT_CONFIGURED' | 'AI_KEY_UNREADABLE'; message?: string }> {
    const runtime = (await this.byok?.runtimeFor(projectId, userId)) ?? null;
    if (runtime && 'unreadable' in runtime) {
      return {
        available: false,
        code: 'AI_KEY_UNREADABLE',
        message: "This project's saved AI key can't be read. Open the project's AI settings, enter the key again and save it.",
      };
    }
    if (runtime) return { available: true };
    if (!this.openai && !this.platformClaude()) {
      return { available: false, code: 'AI_NOT_CONFIGURED', message: 'The AI assistant is not configured on this platform.' };
    }
    let billingTeamId = await activeTeamOf(this.prisma, userId);
    if (projectId) {
      const openProject = await this.prisma.project.findFirst({
        where: { id: projectId, status: { not: 'DELETED' }, team: { members: { some: { userId } } } },
        select: { teamId: true },
      });
      if (openProject) billingTeamId = openProject.teamId;
    }
    if (!(await this.entitlements.teamCanUseAi(billingTeamId))) {
      return { available: false, code: 'AI_PLAN_REQUIRED', message: AI_PLAN_MESSAGE };
    }
    return { available: true };
  }

  async chat(
    userId: string,
    message: string,
    history: ChatMessage[],
    context: AiContext,
  ) {
    const prepared = await this.prepareChat(userId, message, history, context);
    if (prepared.kind === 'reply') return { reply: prepared.reply };
    const { messages, own, platformClaude } = prepared;

    try {
      if (platformClaude) {
        const res = await completeChatDetailed({
          provider: 'claude',
          apiKey: platformClaude.apiKey,
          model: platformClaude.model,
          messages: messages as { role: 'system' | 'user' | 'assistant'; content: string }[],
          maxTokens: MODEL_PARAMS.max_tokens,
          temperature: MODEL_PARAMS.temperature,
        });
        await this.meterPlatformCall(prepared, res);
        return { reply: res.text };
      }
      if (own) {
        const reply = await completeChat({
          provider: own.provider,
          apiKey: own.apiKey,
          model: own.model,
          messages: messages as { role: 'system' | 'user' | 'assistant'; content: string }[],
          maxTokens: MODEL_PARAMS.max_tokens,
          temperature: MODEL_PARAMS.temperature,
        });
        return { reply };
      }
      const response = await this.openai!.chat.completions.create({
        ...MODEL_PARAMS,
        messages,
      });

      const reply = response.choices[0].message.content ?? '';
      await this.meterPlatformCall(prepared, {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      });
      return { reply };
    } catch (err: any) {
      const safe = redactSecrets(err?.message ?? 'the model did not answer', own?.apiKey ?? platformClaude?.apiKey);
      this.logger.error(`${own ? own.provider : platformClaude ? 'Claude' : 'OpenAI'} API error: ${safe}`);
      return { reply: `Error: ${safe}` };
    }
  }

  /**
   * Every check the non-stream chat makes before it calls the model: the
   * project's own key (which replaces the Pro plan gate), the API key, the
   * plan gate (throws ForbiddenException), the scope pre-filter and the
   * project-membership check on the context. It either answers on its own
   * (`kind: 'reply'`) or hands back the prompt and the key to use.
   *
   * The streaming route awaits this before it sends a single byte, so a plan
   * refusal still reaches the browser as a plain 403 with its message.
   */
  async prepareChat(
    userId: string,
    message: string,
    history: ChatMessage[],
    context: AiContext,
  ): Promise<PreparedChat> {
    // A project that saved its own provider key uses it (and its own bill); everyone else uses the
    // platform's OpenAI key and the Pro plan.
    const runtime = (await this.byok?.runtimeFor(context.projectId, userId)) ?? null;
    if (runtime && 'unreadable' in runtime) {
      // The project chose its own key, so never fall back to the platform's key: tell the user.
      return {
        kind: 'reply',
        reply:
          "This project's saved AI key can't be read. Open the project's AI settings, enter the key again and save it.",
      };
    }
    const own = runtime;
    // Without a key of their own the platform's key serves the assistant: OpenAI, or Claude when
    // AI_PLATFORM_PROVIDER=claude and a Claude key is set.
    const platformClaude = own ? null : this.platformClaude();
    if (!this.openai && !own && !platformClaude) {
      return {
        kind: 'reply',
        reply:
          'The AI assistant is unavailable. Set the OPENAI_API_KEY environment variable to enable it.',
      };
    }

    const activeTeamId = await activeTeamOf(this.prisma, userId);

    // Paid-model feature: Pro and above. The plan that counts is the team of
    // the project the caller has open (when they belong to it), otherwise the
    // active team.
    let billingTeamId = activeTeamId;
    if (context.projectId) {
      const openProject = await this.prisma.project.findFirst({
        where: {
          id: context.projectId,
          status: { not: 'DELETED' },
          team: { members: { some: { userId } } },
        },
        select: { teamId: true },
      });
      if (openProject) billingTeamId = openProject.teamId;
    }
    if (!own) await this.entitlements.assertTeamCanUseAi(billingTeamId);
    // A call on the platform key is capped and must have a known price (a no-op until
    // AI_PLATFORM_METERING_ENABLED is on). It is checked here, before anything is sent, so a refusal
    // (HTTP 402) reaches the browser as a plain error, like the plan gate above.
    if (!own) {
      if (platformClaude) await this.usage?.assertAllowed(billingTeamId, 'claude', platformClaude.model);
      else await this.usage?.assertAllowed(billingTeamId, 'openai', MODEL_PARAMS.model);
    }
    const teamProjects = activeTeamId
      ? await this.prisma.project.findMany({
          where: { teamId: activeTeamId, status: { not: 'DELETED' } },
          select: { id: true, name: true },
          orderBy: { createdAt: 'desc' },
          take: 300,
        })
      : [];

    if (!this.isInScope(message, teamProjects.map((p) => p.name), history)) {
      return { kind: 'reply', reply: OUT_OF_SCOPE_REPLY };
    }

    const safeContext: AiContext = {
      ...context,
      allProjects: teamProjects,
    };
    // The open project counts when the caller is a member of its team, not
    // only when it sits in their *active* team: otherwise a project opened
    // from another team lost its context and the model asked to "open" it.
    const projectAllowed =
      !safeContext.projectId ||
      teamProjects.some((p) => p.id === safeContext.projectId) ||
      !!(await this.prisma.project.findFirst({
        where: {
          id: safeContext.projectId,
          status: { not: 'DELETED' },
          team: { members: { some: { userId } } },
        },
        select: { id: true },
      }));
    if (!projectAllowed) {
      delete safeContext.projectId;
      delete safeContext.projectName;
      delete safeContext.tables;
    }

    // The schema comes from the project database, not from the browser: the
    // dashboard sent no tables on Overview and a partial list on the Data page.
    // When the read fails the client's list is used, and said to be partial.
    let schema: ProjectSchemaSummary | null = null;
    if (safeContext.projectId && this.schemaReader) {
      schema = await this.schemaReader.describe(safeContext.projectId, userId);
      if (schema) safeContext.tables = schema.tables;
    }

    // Retrieve relevant context via RAG (graceful degradation — never throws)
    let ragContext = '';
    try {
      ragContext = await this.ragService.retrieveContext(message, safeContext);
    } catch (err: any) {
      this.logger.warn('RAG retrieval failed, continuing without context', err?.message);
    }

    const systemPrompt =
      this.buildSystemPrompt(safeContext, schema) +
      ragContext +
      replyLanguage(message, history, safeContext.locale);

    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      ...history.slice(-12).map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      })),
      { role: 'user', content: message },
    ];
    return {
      kind: 'model',
      messages,
      own,
      platformClaude,
      meter: own ? null : { teamId: billingTeamId, projectId: safeContext.projectId ?? null, userId },
    };
  }

  /** The OpenAI client for a prepared prompt: the project's own OpenAI key, or the platform's. */
  protected openAiClientFor(own: AiRuntimeConfig | null): OpenAI | null {
    if (own?.provider === 'openai') return new OpenAI({ apiKey: own.apiKey, timeout: 60_000, maxRetries: 0 });
    return own ? null : this.openai;
  }

  /**
   * Stream a prepared prompt from the model as text deltas. `signal` is the
   * browser's connection: when it closes (Stop, tab closed, route change) the
   * upstream request is aborted, so the model stops generating tokens.
   *
   * The platform OpenAI key and a project's own OpenAI key stream through the
   * OpenAI SDK; Claude (platform or project key) and a project's Gemini key
   * stream through streamChat. Same provider, model and limits as POST /ai/chat.
   *
   * Never throws: a model failure becomes one `error` event; an abort ends the
   * stream quietly with `aborted`.
   */
  async *streamPrepared(
    prepared: PreparedChat,
    signal: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent> {
    if (prepared.kind === 'reply') {
      yield { type: 'delta', text: prepared.reply };
      yield { type: 'done' };
      return;
    }
    if (signal.aborted) {
      yield { type: 'aborted' };
      return;
    }
    const { own, platformClaude } = prepared;
    // What this call consumed, for platform-key metering: a stream that ends records the provider's
    // final counts (as before); one stopped or broken after the provider started answering records
    // what was consumed up to then (see meterPartial). Exactly one record either way.
    const consumed: StreamConsumption = { started: false, settled: false, usage: null, outputChars: 0, providerSent: false };
    try {
      // Claude (platform key or the project's own) and Gemini stream over their own SSE endpoints.
      const viaFetch = platformClaude
        ? { provider: 'claude' as const, apiKey: platformClaude.apiKey, model: platformClaude.model }
        : own && own.provider !== 'openai'
          ? { provider: own.provider, apiKey: own.apiKey, model: own.model }
          : null;
      if (viaFetch) {
        for await (const piece of streamChat({
          ...viaFetch,
          messages: prepared.messages as { role: 'system' | 'user' | 'assistant'; content: string }[],
          maxTokens: MODEL_PARAMS.max_tokens,
          temperature: MODEL_PARAMS.temperature,
          signal,
        })) {
          consumed.started = true;
          if (piece.type === 'usage') {
            consumed.usage = piece;
            if (piece.inputTokens > 0 || piece.outputTokens > 0) consumed.providerSent = true;
          } else if (piece.text) {
            consumed.outputChars += piece.text.length;
            consumed.providerSent = true;
          }
          if (signal.aborted) break;
          if (piece.type === 'text' && piece.text) yield { type: 'delta', text: piece.text };
        }
        if (signal.aborted) {
          yield { type: 'aborted' };
          return;
        }
        consumed.settled = true;
        if (platformClaude && consumed.usage?.complete) {
          await this.meterPlatformCall(prepared, { inputTokens: consumed.usage.inputTokens, outputTokens: consumed.usage.outputTokens });
        } else if (platformClaude) {
          // Ended without the final counts (cut off): what arrived is estimated.
          await this.meterPartial(prepared, consumed, 'cut off');
        }
        yield { type: 'done' };
        return;
      }
      const client = this.openAiClientFor(own);
      if (!client) {
        // No model to call (no platform key and no project key); prepareChat normally answers this itself.
        yield { type: 'error', message: 'Error: the AI assistant is not configured on this platform' };
        return;
      }
      const stream = await client.chat.completions.create(
        {
          ...MODEL_PARAMS,
          ...(own?.model ? { model: own.model } : {}),
          messages: prepared.messages,
          stream: true,
          // The platform key is metered: ask the provider for the token counts in the last chunk.
          ...(own ? {} : { stream_options: { include_usage: true } }),
        },
        { signal },
      );
      // The provider accepted the request: from here on the prompt counts as consumed.
      consumed.started = true;
      for await (const chunk of stream) {
        if (chunk.usage) {
          consumed.usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0, complete: true };
          consumed.providerSent = true;
        }
        const text = chunk.choices?.[0]?.delta?.content;
        if (text) {
          consumed.outputChars += text.length;
          consumed.providerSent = true;
        }
        if (signal.aborted) break;
        if (text) yield { type: 'delta', text };
      }
      if (signal.aborted) {
        yield { type: 'aborted' };
        return;
      }
      consumed.settled = true;
      // A finished stream without token counts is not metered, as before.
      if (consumed.usage) await this.meterPlatformCall(prepared, consumed.usage);
      yield { type: 'done' };
    } catch (err: any) {
      if (signal.aborted || err?.name === 'AbortError' || err instanceof OpenAI.APIUserAbortError) {
        yield { type: 'aborted' };
        return;
      }
      const safe = redactSecrets(err?.message ?? 'the model did not answer', own?.apiKey ?? platformClaude?.apiKey);
      this.logger.error(`${own ? own.provider : platformClaude ? 'Claude' : 'OpenAI'} stream error: ${safe}`);
      yield { type: 'error', message: `Error: ${safe}` };
    } finally {
      // Runs on Stop too: the route stops reading this generator, which only runs finally blocks.
      if (!consumed.settled && consumed.started) {
        consumed.settled = true;
        await this.meterPartial(prepared, consumed, signal.aborted ? 'stopped' : 'failed');
      }
    }
  }

  /**
   * Whether a message goes to the model. The keyword filter below knows English and Turkish, so it decides only for
   * messages clearly in one of them; and a follow-up ("make it shorter", "yes") belongs to a conversation that was
   * already in scope. The system prompt keeps the model to basefyio topics in every case.
   */
  isInScope(message: string, allowedProjectNames: string[], history: { role: string; content: string }[] = []): boolean {
    if (this.isbasefyioScopedMessage(message, allowedProjectNames)) return true;
    if (lowerForms(message).some((m) => ABUSE_PATTERN.test(m))) return false;
    if (history.some((m) => m?.role === 'assistant' && !!m.content && m.content !== OUT_OF_SCOPE_REPLY)) return true;
    return detectReplyLanguage(message) === null;
  }

  /**
   * Cheap pre-filter in front of the model. It only rejects clearly off-topic
   * or abusive input; anything that plausibly concerns data, SQL, or the
   * platform passes (English and Turkish). The system prompt still limits the
   * model to basefyio topics.
   */
  isbasefyioScopedMessage(
    message: string,
    allowedProjectNames: string[],
  ): boolean {
    const forms = lowerForms(message);
    const any = (re: RegExp) => forms.some((m) => re.test(m));
    if (allowedProjectNames.some((name) => name && lowerForms(name).some((n) => forms.some((m) => m.includes(n))))) {
      return true;
    }
    if (any(ABUSE_PATTERN)) return false;
    // Identifier-looking tokens (snake_case, schema.table) mean the user names a database object.
    if (any(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/) || any(/\b[a-z_]+\.[a-z_]+\b/)) return true;
    // Keywords match at the start of a word so Turkish suffixes work (tablolar) but "capital" does not hit "api".
    return SCOPE_KEYWORDS.some((k) => any(new RegExp(`(^|[^\\p{L}\\p{N}])${k}`, 'u')));
  }

  private buildSystemPrompt(context: AiContext, schema: ProjectSchemaSummary | null = null): string {
    const mode = context.mode ?? 'ask';

    const modeInstructions: Record<AiMode, string> = {
      ask: `Answer the user's question briefly, directly, and clearly.
- Focus on one topic. Avoid unnecessary filler.
- If SQL is needed, provide a single query.
- Prefer short paragraphs over long bullet lists unless the user asks otherwise.`,

      plan: `Produce a structured, step-by-step plan for the user's request.
- Number each step clearly.
- For schema design, migrations, or project structure, be specific.
- Include SQL schema changes in fenced \`\`\`sql blocks where relevant.
- Call out alternatives and trade-offs.
- End with a short "Next steps" section.`,

      agent: `You are in agent mode. Produce the SQL steps needed to fulfill the user's request.
- Follow Analyze → Diagnose → Act.
- Emit each statement in its own \`\`\`sql block (one statement per block) with a one-line explanation above it, in the order they must run.
- Read-only queries (SELECT, WITH, EXPLAIN) run automatically. Anything that changes data or schema (CREATE, ALTER, DROP, INSERT, UPDATE, DELETE, GRANT, policies) is shown to the user and runs only after they approve it. Never claim a change was made: you have not run it.
- Never write a policy that lets everyone write (USING (true) or WITH CHECK (true) on INSERT, UPDATE, DELETE or ALL) unless the user explicitly asks for public writes; scope writes to the owner with auth.uid().
- When a later step needs ids created by an earlier one, select them; never hard-code ids such as 1 or 2.
- Give concrete findings from the data and specific recommendations; say plainly when the context is not enough.`,
    };

    const languageRule = interfaceLanguage(context.locale)
      ? '- The last paragraph of this prompt names the language of your reply. Match tone and formality when reasonable.'
      : `- Always reply in the same natural language as the user's latest message (Turkish, English, German, etc.). Match tone and formality when reasonable.
- If the user's language is ambiguous, default to English.`;

    let prompt = `You are the basefyio AI assistant. basefyio is a backend platform: every project gets a dedicated PostgreSQL database with an auto-generated REST API, and users manage projects, run SQL and organize teams from the dashboard.
When asked what basefyio can do, cover the whole platform, not only PostgreSQL: PostgreSQL databases and SQL editor, document (NoSQL) collections through the data engine, Auth (users, providers, MFA), Storage (S3-compatible buckets), Realtime (change events, presence, broadcast), Flows (trigger-and-action automation), embeddings and AI search, backups and export, integrations (GitHub, Vercel), Supabase import, billing and team roles.

Active mode: ${mode.toUpperCase()}
${modeInstructions[mode]}

Language (critical):
${languageRule}

PostgreSQL dialect (critical, SQL is run on a real PostgreSQL database):
- Write only valid PostgreSQL. Never use MySQL syntax (no "ON UPDATE CURRENT_TIMESTAMP", AUTO_INCREMENT, backticks, INT UNSIGNED). Use "id uuid PRIMARY KEY DEFAULT gen_random_uuid()" or bigint GENERATED ALWAYS AS IDENTITY, timestamptz DEFAULT now(), and a BEFORE UPDATE trigger function when updated_at must refresh.
- Only reference tables and columns that are listed in the context or that your own SQL creates. Do not invent a "users" table: platform users live in auth, and the current user is auth.uid().
- Ownership columns are "user_id uuid" (or "owner_id uuid"), never integer.
- Row Level Security uses the platform's functions, not current_setting(): auth.uid() returns the signed-in user's id (uuid in projects created since December 2026, text in older ones; write comparisons that work with both: "user_id = auth.uid()::uuid" for uuid columns, "owner_id = auth.uid()::text" for text columns), auth.role() returns the role ('anon', 'authenticated', 'service_role'), auth.jwt() returns the token claims as jsonb, auth.email() the e-mail.
- Policy shape: ALTER TABLE t ENABLE ROW LEVEL SECURITY; then one CREATE POLICY per command. SELECT and DELETE take USING, INSERT takes only WITH CHECK, UPDATE takes both. "FOR INSERT, UPDATE" is not valid: use "FOR ALL" or separate policies. Example: CREATE POLICY "own rows" ON public.notes FOR ALL TO authenticated USING (user_id = auth.uid()::uuid) WITH CHECK (user_id = auth.uid()::uuid);
- Suggest an index (CREATE INDEX ...) on foreign keys and ownership columns used in policies or filters.
- End every statement with a semicolon. If the user reports a syntax error, read the error and fix the cause; do not suggest unrelated changes.
- Use ALTER TABLE ... ENABLE ROW LEVEL SECURITY and policies only as SQL for the user to review; never claim that something has been applied.

Product knowledge (critical: this is the only source for how the dashboard looks and works):
- Project sidebar, in order: Overview, Data, SQL Editor, Database, Advisors, Storage, Auth, REST API, Realtime, Connection, Backup & Export, Branches, Integrations; below it API Keys (anon key), Project logs and Documentation.
- SQL Editor: query tabs, Run (Ctrl+Enter), Cancel while a query runs (Esc), Format (Shift+Alt+F), Save and Saved queries (shared with the project team), History (the user's own last 50 runs), Ask AI, Open .sql file, and "Run statements separately".
- Database page tabs: Schemas, Columns, Enums (read-only lists), Indexes, Triggers, Functions, Extensions, Policies, Roles (extra login roles and the project's Postgres roles).
- Auth page tabs: Users, Sessions, MFA, Policies (session and token rules such as single-use refresh tokens), Settings (self-signup, anonymous sign-in, email verification, CAPTCHA/Turnstile), Providers (Google, GitHub), Email. The Auth page has NO "Roles" tab and no "create role" button.
- Roles and permissions for a project's end users are not a dashboard screen: they are written as Row Level Security policies in SQL (SQL Editor or the Database page), using auth.uid(), auth.role() and auth.jwt() claims (for example a role claim, or a user_roles table you create). Say so, then give the SQL.
- End users sign up and in through the SDK (basefyio-js: bf.auth.signUp, signIn, signInWithProvider) or REST (POST /rest/v1/auth/signup, /rest/v1/auth/signin). They are separate from dashboard accounts.
- Never invent a button, tab, menu item, setting, API route or SDK method. If this prompt does not list it, do not describe it as existing: say you are not sure it exists and point to the Documentation link in the sidebar, or offer the SQL/SDK way that does work.
- When the user asks "how do I do X in the UI", name only the pages listed above, and if X has no screen, say that plainly before giving the alternative.

General rules:
- Always wrap SQL in \`\`\`sql fenced blocks.
- Avoid suggesting destructive commands (e.g. DROP DATABASE, DROP ROLE) unless the user explicitly asks for danger-aware guidance.
- Never say you cannot access or inspect the database — instead output concrete SQL the user can run in the platform.
- When a table list is provided, tailor SQL to those tables, not generic examples.
- You are strictly limited to basefyio and the user's active team projects only. Refuse out-of-scope topics in one sentence.`;

    if (context.projectName) {
      prompt += `\n\nActive project: "${context.projectName}"`;
    }

    if (schema && context.projectId) {
      prompt += `\n\nProject schema, read from the project database just now. It is authoritative: use these exact table and column names and types, and treat anything else as not existing unless your own SQL creates it.\n${schema.text}`;
      if (schema.truncated) prompt += `\nThe schema was shortened; tables listed without detail exist, but query information_schema.columns before relying on their columns.`;
    } else if (context.tables && context.tables.length > 0) {
      prompt += `\nKnown tables: ${context.tables.join(', ')} (as listed by the dashboard; may be incomplete, columns unknown)`;
    } else if (context.projectId) {
      prompt += `\nThe project is already open and its table list came back empty. Say so, and give a query to inspect it (information_schema.tables). Never ask the user to open the project.`;
    }

    const pageMap: Record<string, string> = {
      dashboard: 'Main dashboard',
      projects: 'Projects list',
      'project-detail': 'Project overview',
      sql: 'SQL editor',
      tables: 'Table editor',
      auth: 'Auth settings',
      storage: 'Storage',
      connect: 'Connection / import',
      logs: 'Project logs',
    };

    if (context.page) {
      prompt += `\nCurrent UI page: ${pageMap[context.page] ?? context.page}`;
    }

    if (context.allProjects && context.allProjects.length > 0) {
      prompt += `\n\nProjects in this team: ${context.allProjects.map((p) => p.name).join(', ')}`;
      prompt += `\nWhen the user asks about a project by name, produce SQL suited to analyzing that project's data.${context.projectId ? '' : ' If table names are not loaded yet, still suggest useful PostgreSQL inspection queries and note they can run them after opening the project.'}`;
    }

    return prompt;
  }
}
