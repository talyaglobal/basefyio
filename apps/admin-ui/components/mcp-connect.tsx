'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { toast } from 'sonner';
import { Bot, Check, Copy, Loader2 } from 'lucide-react';
import { copyText } from '@/lib/copy-text';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import type { CreatedApiToken } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { McpSetupBlocks, MCP_READ_ONLY_SCOPES, MCP_TOKEN_ENV, MCP_TOOL_SCOPES, mcpServerUrl } from '@/components/mcp-setup';

/** One paste for an AI agent: it reads the token from the environment, so the prompt is safe to share. */
function agentPrompt(t: Translator<'mcp.connect'>): string {
  return t('prompt', {
    url: mcpServerUrl(),
    header: `Authorization: Bearer \${${MCP_TOKEN_ENV}}`,
    variable: MCP_TOKEN_ENV,
    command: `claude mcp add --transport http basefyio ${mcpServerUrl()} --header "Authorization: Bearer \${${MCP_TOKEN_ENV}}"`,
  });
}

export function McpConnect() {
  const t = useTranslations('mcp.connect');
  const tErrors = useTranslations('errors');
  const [write, setWrite] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);

  const create = async () => {
    setCreating(true);
    try {
      const res = await api.apiTokens.create({
        name: write ? 'mcp-agent-write' : 'mcp-agent',
        scopes: write ? MCP_TOOL_SCOPES : MCP_READ_ONLY_SCOPES,
      });
      setCreated(res);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('createFailed') }));
    } finally {
      setCreating(false);
    }
  };

  const copy = async (text: string, done: (v: boolean) => void) => {
    if (!(await copyText(text))) return;
    done(true);
    setTimeout(() => done(false), 1500);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Bot />}
        title="MCP" // i18n-lint-disable-line -- a protocol name
        description={t('description')}
      />

      <div className="space-y-3 rounded-md border bg-card p-4" data-tour="mcp-create">
        <p className="text-sm font-semibold">{t('createHeading')}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {[
            { v: false, title: t('readOnly'), text: t('readOnlyText') },
            { v: true, title: t('readWrite'), text: t('readWriteText') },
          ].map((o) => (
            <button
              key={o.title}
              type="button"
              onClick={() => setWrite(o.v)}
              aria-pressed={write === o.v}
              disabled={!!created}
              className={`flex-1 rounded-lg border p-3 text-left text-sm transition ${
                write === o.v ? 'border-primary bg-selected' : 'hover:bg-accent'
              }`}
            >
              <span className="font-medium">{o.title}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{o.text}</span>
            </button>
          ))}
        </div>
        {created ? (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              {t('shownOnce', { variable: MCP_TOKEN_ENV })}
            </p>
            <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
              <code className="min-w-0 flex-1 truncate text-xs">{created.token}</code>
              <Button aria-label={t('copyToken')} size="sm" variant="outline" onClick={() => copy(created.token, setCopiedToken)}>
                {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>
        ) : (
          <Button onClick={create} disabled={creating}>
            {creating && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {t('createToken')}
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          {t.rich('manage', {
            tokens: (chunks) => <Link href="/dashboard/account/api-tokens" className="underline">{chunks}</Link>,
          })}
        </p>
      </div>

      <div className="space-y-3 rounded-md border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold">{t('pasteHeading')}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => copy(agentPrompt(t), setCopiedPrompt)}
            data-tour="mcp-copy-prompt"
          >
            {copiedPrompt ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
            {copiedPrompt ? t('copied') : t('copyPrompt')}
          </Button>
        </div>
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border bg-muted/50 p-3 text-xs leading-relaxed">
          <code>{agentPrompt(t)}</code>
        </pre>
      </div>

      <McpSetupBlocks />
    </div>
  );
}
