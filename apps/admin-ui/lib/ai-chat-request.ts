import { documentLocale } from './i18n/document-locale';

/**
 * The body of POST /ai/chat and /ai/chat/stream. Every chat goes through here, so every one says which
 * language the interface is in; the API ignores a language it does not know.
 */
export function aiChatBody(message: string, history: { role: 'user' | 'assistant'; content: string }[], context: object): string {
  return JSON.stringify({ message, history, context: { ...context, locale: documentLocale().lang } });
}
